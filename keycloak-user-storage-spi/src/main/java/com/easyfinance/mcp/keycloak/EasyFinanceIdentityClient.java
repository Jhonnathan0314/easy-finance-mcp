package com.easyfinance.mcp.keycloak;

import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

final class EasyFinanceIdentityClient {
    private final HttpClient http;
    private final ObjectMapper json;
    private final URI base;

    EasyFinanceIdentityClient(HttpClient http, ObjectMapper json, URI base) { this.http = http; this.json = json; this.base = base; }

    Identity lookup(String email) { return post("/internal/identity/keycloak/lookup", new Lookup(email), Identity.class); }
    Identity lookupById(Long userId) { return post("/internal/identity/keycloak/lookup-by-id", new LookupById(userId), Identity.class); }
    Identity validate(String email, String password) { return post("/internal/identity/keycloak/validate-credentials", new Credentials(email, password), Identity.class); }

    private <T> T post(String path, Object body, Class<T> type) {
        try {
            HttpRequest request = HttpRequest.newBuilder(base.resolve(path)).timeout(Duration.ofSeconds(5))
                    .header("content-type", "application/json").POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body))).build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) return null;
            return json.readValue(response.body(), type);
        } catch (IOException | InterruptedException ex) {
            Thread.currentThread().interrupt();
            return null;
        }
    }

    record Lookup(String email) { }
    record LookupById(Long userId) { }
    record Credentials(String email, String password) { }
    record Identity(Long userId, String email, String fullName, Long participantId, java.util.Set<String> globalRoles) { }
}
