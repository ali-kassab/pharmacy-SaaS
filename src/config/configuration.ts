import { Environment, validateEnvironment } from './env.validation';

export interface AppConfiguration {
  nodeEnv: Environment['NODE_ENV'];
  port: number;
  databaseUrl: string;
  appDatabaseUrl: string;
  isProduction: boolean;
}

/** Typed view of the validated environment, registered with ConfigModule. */
export function configuration(): AppConfiguration {
  const env = validateEnvironment(process.env as Record<string, unknown>);

  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    appDatabaseUrl: env.APP_DATABASE_URL,
    isProduction: env.NODE_ENV === 'production',
  };
}
