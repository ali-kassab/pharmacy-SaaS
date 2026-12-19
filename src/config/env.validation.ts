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
  DATABASE_URL: string;
}

const NODE_ENVS: readonly NodeEnv[] = ['development', 'test', 'production'];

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
  } else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push('DATABASE_URL must be a postgres:// or postgresql:// connection string');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  }

  return {
    NODE_ENV: nodeEnv as NodeEnv,
    PORT: port,
    DATABASE_URL: databaseUrl,
  };
}
