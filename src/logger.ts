import type { Config } from './config.js';

export interface LogEvent { tool?: string; duration_ms?: number; category: string; correlation_id?: string }
export function createLogger(level: Config['logLevel'], write: (text: string) => void = text => { process.stderr.write(text); }) {
  return (event: LogEvent) => {
    if (level === 'silent' || (level === 'error' && event.category === 'success')) return;
    // Construct an allowlisted record: extra runtime properties are never serialized.
    write(JSON.stringify({ timestamp: new Date().toISOString(), tool: event.tool, duration_ms: event.duration_ms,
      category: event.category, correlation_id: event.correlation_id }) + '\n');
  };
}
