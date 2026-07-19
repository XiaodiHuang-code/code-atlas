import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const environmentFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(environmentFile)) process.loadEnvFile(environmentFile);

const { createApp } = await import('./app.js');

const port = Number.parseInt(process.env.PORT || '3001', 10);
const host = process.env.HOST || '127.0.0.1';
const production = process.env.NODE_ENV === 'production';
const app = createApp({ production });

app.listen(port, host, () => {
  console.log(`Code Atlas server running on http://${host}:${port}`);
  console.log(`Mode: ${production ? 'production' : 'development'}`);
});
