package com.easyfinance.mcp.keycloak;

import org.keycloak.component.ComponentModel;
import org.keycloak.credential.CredentialInput;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserModel;
import org.keycloak.models.credential.PasswordCredentialModel;
import org.keycloak.credential.CredentialInputValidator;
import org.keycloak.storage.UserStorageProvider;
import org.keycloak.storage.UserStorageProviderFactory;
import org.keycloak.storage.StorageId;
import org.keycloak.storage.user.UserLookupProvider;
import org.keycloak.storage.adapter.AbstractUserAdapterFederatedStorage;
import org.keycloak.provider.ProviderConfigProperty;

import java.net.URI;
import java.net.http.HttpClient;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.HashMap;

public final class EasyFinanceUserStorageProvider implements UserStorageProvider, UserLookupProvider, CredentialInputValidator {
    private final KeycloakSession session;
    private final ComponentModel model;
    private final EasyFinanceIdentityClient identity;
    private final RealmModel realm;

    public EasyFinanceUserStorageProvider(KeycloakSession session, ComponentModel model, EasyFinanceIdentityClient identity) {
        this.session = session; this.model = model; this.identity = identity; this.realm = session.getContext().getRealm();
    }

    @Override public UserModel getUserById(RealmModel realm, String id) {
        String external = StorageId.externalId(id);
        return external == null ? null : from(identity.lookupById(Long.valueOf(external)));
    }
    @Override public UserModel getUserByUsername(RealmModel realm, String username) { return from(identity.lookup(username)); }
    @Override public UserModel getUserByEmail(RealmModel realm, String email) { return from(identity.lookup(email)); }
    @Override public boolean supportsCredentialType(String type) { return PasswordCredentialModel.TYPE.equals(type); }
    @Override public boolean isConfiguredFor(RealmModel realm, UserModel user, String type) { return supportsCredentialType(type); }
    @Override public boolean isValid(RealmModel realm, UserModel user, CredentialInput input) {
        if (!supportsCredentialType(input.getType())) return false;
        return identity.validate(user.getUsername(), input.getChallengeResponse()) != null;
    }
    private UserModel from(EasyFinanceIdentityClient.Identity value) { return value == null ? null : new Adapter(session, realm, model, value); }
    @Override public void preRemove(RealmModel realm) { }
    @Override public void preRemove(RealmModel realm, org.keycloak.models.GroupModel group) { }
    @Override public void close() { }

    private static final class Adapter extends AbstractUserAdapterFederatedStorage {
        private final EasyFinanceIdentityClient.Identity value;
        Adapter(KeycloakSession session, RealmModel realm, ComponentModel model, EasyFinanceIdentityClient.Identity value) { super(session, realm, model); this.value = value; }
        @Override public String getId() { return StorageId.keycloakId(storageProviderModel, value.userId().toString()); }
        @Override public String getUsername() { return value.email(); }
        @Override public void setUsername(String username) { throw new UnsupportedOperationException("Read-only federated identity"); }
        @Override public String getEmail() { return value.email(); }
        @Override public String getFirstName() {
            String fullName = value.fullName() == null ? "User" : value.fullName().trim();
            int separator = fullName.indexOf(' ');
            return separator < 0 ? fullName : fullName.substring(0, separator);
        }
        @Override public String getLastName() {
            String fullName = value.fullName() == null ? "User" : value.fullName().trim();
            int separator = fullName.indexOf(' ');
            return separator < 0 ? "User" : fullName.substring(separator + 1).trim();
        }
        @Override public String getFirstAttribute(String name) {
            if ("ef_user_id".equals(name)) return value.userId().toString();
            if ("ef_participant_id".equals(name)) return value.participantId().toString();
            return super.getFirstAttribute(name);
        }
        @Override public Map<String, List<String>> getAttributes() {
            Map<String, List<String>> attributes = new HashMap<>(super.getAttributes());
            attributes.put("ef_user_id", List.of(value.userId().toString()));
            attributes.put("ef_participant_id", List.of(value.participantId().toString()));
            return attributes;
        }
        @Override public boolean isEmailVerified() { return true; }
        @Override public boolean isEnabled() { return true; }
    }

    public static final class Factory implements UserStorageProviderFactory<EasyFinanceUserStorageProvider> {
        public static final String ID = "easy-finance-internal";
        @Override public String getId() { return ID; }
        @Override public List<ProviderConfigProperty> getConfigProperties() {
            return List.of(
                    property("backendUrl", "Backend URL", "HTTPS base URL of the internal identity bridge."),
                    property("backendMtlsRequired", "Require backend mTLS", "Must remain true outside isolated development."),
                    property("backendMtlsKeyStore", "Client PKCS12 keystore", "External PKCS12 keystore containing the client certificate and key."),
                    property("backendMtlsTrustStore", "Backend PKCS12 truststore", "External PKCS12 truststore containing the backend CA."),
                    property("backendMtlsStorePassword", "PKCS12 password", "External secret used to open both stores.")
            );
        }
        @Override public EasyFinanceUserStorageProvider create(KeycloakSession session, ComponentModel model) {
            URI base = URI.create(model.get("backendUrl"));
            return new EasyFinanceUserStorageProvider(session, model, new EasyFinanceIdentityClient(client(model), new com.fasterxml.jackson.databind.ObjectMapper(), base));
        }
        @Override public void close() { }

        private static HttpClient client(ComponentModel model) {
            HttpClient.Builder builder = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5));
            if (Boolean.parseBoolean(valueOrDefault(model, "backendMtlsRequired", "true"))) {
                try {
                    char[] password = valueOrDefault(model, "backendMtlsStorePassword", "").toCharArray();
                    KeyStore keyStore = KeyStore.getInstance("PKCS12");
                    try (InputStream input = Files.newInputStream(Path.of(required(model, "backendMtlsKeyStore")))) { keyStore.load(input, password); }
                    KeyManagerFactory keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
                    keys.init(keyStore, password);

                    KeyStore trustStore = KeyStore.getInstance("PKCS12");
                    try (InputStream input = Files.newInputStream(Path.of(required(model, "backendMtlsTrustStore")))) { trustStore.load(input, password); }
                    TrustManagerFactory trusts = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
                    trusts.init(trustStore);

                    SSLContext ssl = SSLContext.getInstance("TLS");
                    ssl.init(keys.getKeyManagers(), trusts.getTrustManagers(), null);
                    builder.sslContext(ssl);
                    return builder.build();
                } catch (Exception ex) {
                    throw new IllegalStateException("Keycloak User Storage mTLS configuration is invalid.", ex);
                }
            }
            return builder.build();
        }

        private static String required(ComponentModel model, String name) {
            String value = model.get(name);
            if (value == null || value.isBlank()) throw new IllegalStateException(name + " is required when backendMtlsRequired=true.");
            return value;
        }

        private static String valueOrDefault(ComponentModel model, String name, String fallback) {
            String value = model.get(name);
            return value == null ? fallback : value;
        }

        private static ProviderConfigProperty property(String name, String label, String helpText) {
            return new ProviderConfigProperty(name, label, helpText, ProviderConfigProperty.STRING_TYPE, null);
        }
    }
}
