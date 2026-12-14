export const TOOLS = [
  { name: 'get_financial_report', description: 'Consulta consolidada de lectura EF-19; no registra movimientos.', sections: null },
  { name: 'get_budget_status', description: 'Consulta presupuesto y ejecución efectiva EF-16.', sections: ['BUDGETS'] },
  { name: 'get_debt_status', description: 'Consulta deudas y pagos sin crear movimientos.', sections: ['DEBTS'] },
  { name: 'get_cash_and_position', description: 'Consulta caja y posición financiera, preservando UNKNOWN.', sections: ['CASH', 'POSITION'] },
  { name: 'get_funds_goals_projects', description: 'Consulta fondos, metas y proyectos sin duplicar caja.', sections: ['FUNDS_GOALS', 'GOALS', 'PROJECTS'] },
  { name: 'get_forecast', description: 'Consulta proyección EF-17 sin persistir escenarios ni movimientos.', sections: ['FORECAST'] }
].map(({ name, description, sections }) => ({ name, description, securitySchemes: [{ type: 'oauth2', scopes: ['finance:read'] }], inputSchema: { type: 'object', additionalProperties: false, required: ['accountId', 'from', 'to'], properties: { accountId: { type: 'integer', minimum: 1 }, from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' }, asOf: { type: 'string', format: 'date' }, periodType: { type: 'string', enum: ['CALENDAR_MONTH', 'FINANCIAL_CYCLE', 'RETROSPECTIVE_CYCLE'] }, cycleStartDay: { type: 'integer', minimum: 1, maximum: 28 }, participantId: { type: 'integer', minimum: 1 }, categoryId: { type: 'integer', minimum: 1 }, categoryScope: { type: 'string', enum: ['EXACT', 'DESCENDANTS'] }, includeForecast: { type: 'boolean' }, forecastScenario: { type: 'string', enum: ['BASE', 'OPTIMISTIC', 'CONSERVATIVE'] }, forecastHorizon: { type: 'integer', enum: [3, 6, 12] } } }, sections }));

export function toolByName(name) { return TOOLS.find((tool) => tool.name === name); }

export async function callTool(name, args, identity, backend) {
  const tool = toolByName(name);
  if (!tool) throw new ToolError('UNKNOWN_TOOL', 'The requested tool is not available.');
  validate(args);
  const query = { ...args, sections: tool.sections ?? args.sections, includeForecast: name === 'get_forecast' || args.includeForecast === true };
  return backend.queryReport(identity, args.accountId, query);
}

function validate(args) {
  if (!Number.isInteger(args.accountId) || args.accountId < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(args.from) || !/^\d{4}-\d{2}-\d{2}$/.test(args.to)) throw new ToolError('INVALID_QUERY', 'accountId, from and to are required and must be valid.');
  if (args.from > args.to) throw new ToolError('INVALID_QUERY', 'from must not be after to.');
}

export class ToolError extends Error { constructor(code, message) { super(message); this.code = code; } }
