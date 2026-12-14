import { createHash, randomUUID } from 'node:crypto';

export function createAuditSink(writer = (event) => console.info(JSON.stringify(event))) {
  return {
    record({ subject, accountId, tool, outcome, correlationId = randomUUID() }) {
      writer({ type: 'MCP_READ', subjectHash: createHash('sha256').update(String(subject)).digest('hex').slice(0, 16), accountId: String(accountId), tool, outcome, correlationId });
    }
  };
}
