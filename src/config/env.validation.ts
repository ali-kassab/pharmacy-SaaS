/**
 * Environment validation.
 *
 * Runs before the application starts. Fails fast with a message that names the
 * offending variables, never their values, so a bad configuration cannot leak a
 * secret into logs.
 */

export type NodeEnv = 'development' | 'test' | 'production';

export interface Environment {
  NODE_ENV: NodeEnv;
  PORT: number;
  /** Owner connection: migrations and maintenance only. */
  DATABASE_URL: string;
  /** Runtime connection: the restricted role the RLS policies apply to. */
  APP_DATABASE_URL: string;
}

const NODE_ENVS: readonly NodeEnv[] = ['development', 'test', 'production'];

function isPostgresUrl(value: string): boolean {
  return value.startsWith('postgres://') || value.startsWith('postgresql://');
}

export function validateEnvironment(raw: Record<string, unknown>): Environment {
  const problems: string[] = [];

  const nodeEnv = String(raw.NODE_ENV ?? 'development');
  if (!NODE_ENVS.includes(nodeEnv as NodeEnv)) {
    problems.push(
      `NODE_ENV must be one of ${NODE_ENVS.join(', ')} (received an unsupported value)`,
    );
  }

  const rawPort = raw.PORT === undefined || raw.PORT === '' ? '3000' : String(raw.PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push('PORT must be an integer between 1 and 65535');
  }

  const databaseUrl = String(raw.DATABASE_URL ?? '').trim();
  if (databaseUrl === '') {
    problems.push('DATABASE_URL is required');
  } else if (!isPostgresUrl(databaseUrl)) {
    problems.push('DATABASE_URL must be a postgres:// or postgresql:// connection string');
  }

  const appDatabaseUrl = String(raw.APP_DATABASE_URL ?? '').trim();
  if (appDatabaseUrl === '') {
    problems.push(
      'APP_DATABASE_URL is required: the application must connect as the restricted role, not as the database owner',
    );
  } else if (!isPostgresUrl(appDatabaseUrl)) {
    problems.push('APP_DATABASE_URL must be a postgres:// or postgresql:// connection string');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv as NodeEnv,
    PORT: port,
    DATABASE_URL: databaseUrl,
    APP_DATABASE_URL: appDatabaseUrl,
  };
}
