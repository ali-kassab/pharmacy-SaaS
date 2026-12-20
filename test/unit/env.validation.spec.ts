import { validateEnvironment } from '../../src/config/env.validation';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://pharmacy@localhost:5432/pharmacy?schema=public',
  APP_DATABASE_URL: 'postgresql://pharmacy_app@localhost:5432/pharmacy?schema=public',
};

describe('validateEnvironment', () => {
  it('returns a typed configuration for a valid environment', () => {
    const env = validateEnvironment(validEnv);

    expect(env).toEqual({
      NODE_ENV: 'test',
      PORT: 3000,
      DATABASE_URL: 'postgresql://pharmacy@localhost:5432/pharmacy?schema=public',
      APP_DATABASE_URL: 'postgresql://pharmacy_app@localhost:5432/pharmacy?schema=public',
    });
  });

  it('defaults NODE_ENV to development and PORT to 3000', () => {
    const env = validateEnvironment({
      DATABASE_URL: validEnv.DATABASE_URL,
      APP_DATABASE_URL: validEnv.APP_DATABASE_URL,
    });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => validateEnvironment({ NODE_ENV: 'test' })).toThrow(/DATABASE_URL is required/);
  });

  it('rejects a missing APP_DATABASE_URL, because the application must not run as the owner', () => {
    expect(() => validateEnvironment({ ...validEnv, APP_DATABASE_URL: '' })).toThrow(
      /APP_DATABASE_URL is required/,
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() =>
      validateEnvironment({ ...validEnv, DATABASE_URL: 'mysql://localhost/pharmacy' }),
    ).toThrow(/must be a postgres/);
  });

  it('rejects an unsupported NODE_ENV', () => {
    expect(() => validateEnvironment({ ...validEnv, NODE_ENV: 'staging' })).toThrow(
      /NODE_ENV must be one of/,
    );
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => validateEnvironment({ ...validEnv, PORT: '70000' })).toThrow(
      /PORT must be an integer/,
    );
  });

  it('never includes secret values in the error message', () => {
    const secret = 'postgresql://user:sup3rs3cret@localhost:5432/pharmacy';
    try {
      validateEnvironment({ NODE_ENV: 'test', PORT: 'not-a-port', DATABASE_URL: secret });
      throw new Error('expected validation to fail');
    } catch (error) {
      expect((error as Error).message).not.toContain('sup3rs3cret');
    }
  });
});
