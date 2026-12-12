import { config } from 'dotenv';

export function loadEnvironment() {
  if (process.env.NODE_ENV === 'production' && !process.env.ENV_FILE) return;
  // Explicit path is recommended for clients launched outside this project.
  config({ path: process.env.ENV_FILE || '.env', quiet: true });
}
