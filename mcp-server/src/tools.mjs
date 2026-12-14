export const TOOLS = [
  { name: 'get_financial_report', description: 'Consulta consolidada de lectura EF-19; no registra movimientos.', sections: null },
  { name: 'get_budget_status', description: 'Consulta presupuesto y ejecución efectiva EF-16.', sections: ['BUDGETS'] },
  { name: 'get_debt_status', description: 'Consulta deudas y pagos sin crear movimientos.', sections: ['DEBTS'] },
  { name: 'get_cash_and_position', description: 'Consulta caja y posición financiera, preservando UNKNOWN.', sections: ['CASH', 'POSITION'] },
  { name: 'get_funds_goals_projects', description: 'Consulta fondos, metas y proyectos sin duplicar caja.', sections: ['FUNDS_GOALS', 'GOALS', 'PROJECTS'] },
  { name: 'get_forecast', description: 'Consulta proyección EF-17 sin persistir escenarios ni movimientos.', sections: ['FORECAST'] }
].map(({ name, description, sections }) => ({
  name,
  description,
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  // Keep the top-level form for MCP clients that already consume it and add
  // the OpenAI-compatible _meta form for per-tool OAuth discovery.
  securitySchemes: [{ type: 'oauth2', scopes: ['finance:read'] }],
  _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['finance:read'] }] },
  inputSchema: { type: 'object', additionalProperties: false, required: ['accountId', 'from', 'to'], properties: { accountId: { type: 'integer', minimum: 1 }, from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' }, asOf: { type: 'string', format: 'date' }, periodType: { type: 'string', enum: ['CALENDAR_MONTH', 'FINANCIAL_CYCLE', 'RETROSPECTIVE_CYCLE'] }, cycleStartDay: { type: 'integer', minimum: 1, maximum: 28 }, participantId: { type: 'integer', minimum: 1 }, categoryId: { type: 'integer', minimum: 1 }, categoryScope: { type: 'string', enum: ['LEAF', 'ROOT', 'TREE'] }, sections: { type: 'array', items: { type: 'string', enum: ['ECONOMIC', 'CASH', 'POSITION', 'CATEGORIES', 'BUDGETS', 'DEBTS', 'RECEIVABLES', 'CARDS', 'FUNDS_GOALS', 'GOALS', 'PROJECTS', 'ASSETS', 'FORECAST'] }, uniqueItems: true }, includeForecast: { type: 'boolean' }, forecastScenario: { type: 'string', enum: ['BASE', 'OPTIMISTIC', 'CONSERVATIVE'] }, forecastHorizon: { type: 'integer', enum: [3, 6, 12] } } }, sections
}));

export function toolByName(name) { return TOOLS.find((tool) => tool.name === name); }

export async function callTool(name, args, identity, backend, correlationId) {
  const tool = toolByName(name);
  if (!tool) throw new ToolError('UNKNOWN_TOOL', 'The requested tool is not available.');
  validate(args);
  const query = { ...args, sections: tool.sections ?? args.sections, includeForecast: name === 'get_forecast' || args.includeForecast === true };
  return backend.queryReport(identity, args.accountId, query, correlationId);
}

function validate(args) {
  if (!Number.isInteger(args.accountId) || args.accountId < 1 || !validDate(args.from) || !validDate(args.to)) throw new ToolError('INVALID_QUERY', 'accountId, from and to are required and must be valid.');
  if (args.from > args.to) throw new ToolError('INVALID_QUERY', 'from must not be after to.');
  if (args.asOf !== undefined && !validDate(args.asOf)) throw new ToolError('INVALID_QUERY', 'asOf must be a valid date.');
  for (const field of ['participantId', 'categoryId']) if (args[field] !== undefined && (!Number.isInteger(args[field]) || args[field] < 1)) throw new ToolError('INVALID_QUERY', `${field} must be a positive integer.`);
  if (args.cycleStartDay !== undefined && (!Number.isInteger(args.cycleStartDay) || args.cycleStartDay < 1 || args.cycleStartDay > 28)) throw new ToolError('INVALID_QUERY', 'cycleStartDay must be between 1 and 28.');
  if (args.sections !== undefined && (!Array.isArray(args.sections) || args.sections.some((section) => !REPORT_SECTIONS.has(section)))) throw new ToolError('INVALID_QUERY', 'sections contains an unsupported EF-19 section.');
  if (args.categoryScope !== undefined && !['LEAF', 'ROOT', 'TREE'].includes(args.categoryScope)) throw new ToolError('INVALID_QUERY', 'categoryScope must be LEAF, ROOT or TREE.');
  if (args.forecastScenario !== undefined && !['BASE', 'OPTIMISTIC', 'CONSERVATIVE'].includes(args.forecastScenario)) throw new ToolError('INVALID_QUERY', 'forecastScenario is invalid.');
  if (args.forecastHorizon !== undefined && ![3, 6, 12].includes(args.forecastHorizon)) throw new ToolError('INVALID_QUERY', 'forecastHorizon must be 3, 6 or 12.');
}

const REPORT_SECTIONS = new Set(['ECONOMIC', 'CASH', 'POSITION', 'CATEGORIES', 'BUDGETS', 'DEBTS', 'RECEIVABLES', 'CARDS', 'FUNDS_GOALS', 'GOALS', 'PROJECTS', 'ASSETS', 'FORECAST']);
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export class ToolError extends Error { constructor(code, message) { super(message); this.code = code; } }
