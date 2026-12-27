// Docker HEALTHCHECK entry point: exits 0 when the running bot has touched its heartbeat file
// recently. Kept separate from index.ts, which would start a second bot. Runs every 30 seconds, so
// it imports the file module directly: the health index would load discord.js and Sapphire.
import { parseEnv } from './config/env.js';
import { heartbeatAge, heartbeatPath, isHealthy } from './features/health/heartbeat-file.js';

const env = parseEnv(process.env);
process.exit(isHealthy(heartbeatAge(heartbeatPath(env.DATABASE_PATH)), Date.now()) ? 0 : 1);
