import { config } from 'dotenv';

export function loadEnvironment() {
  // Explicit path is recommended for clients launched outside this project.
  config({ path: process.env.ENV_FILE || '.env', quiet: true });
}
