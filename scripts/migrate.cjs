require('dotenv/config');

const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const path = require('node:path');

function reportError(error) {
  const code = error.code ? ` [${error.code}]` : '';
  console.error(
    `${error.name || 'Error'}${code}: ${error.message || 'Database operation failed'}`,
  );

  if (error.detail) console.error(error.detail);
  if (error.hint) console.error(error.hint);
  if (error.cause) reportError(error.cause);
  if (error.errors) error.errors.forEach(reportError);

  if (error.code === 'ECONNREFUSED') {
    console.error(
      'PostgreSQL is unavailable. Start it with pnpm db:up and check DATABASE_URL.',
    );
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is required. Configure it in .env or the environment.',
    );
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', (error) => {
    reportError(error);
    process.exitCode = 1;
  });

  try {
    console.log('Applying database migrations...');
    await migrate(drizzle(pool), {
      migrationsFolder: path.join(__dirname, '..', 'drizzle'),
    });
    console.log('Database migrations applied successfully.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  reportError(error);
  process.exitCode = 1;
});
