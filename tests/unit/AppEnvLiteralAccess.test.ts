import { readFileSync } from 'fs';
import { join } from 'path';

import { APP_ENV_KEYS } from '../../src/config/schema';

const envSource = readFileSync(join(__dirname, '../../src/config/env.ts'), 'utf8');

describe('env.ts literal access', () => {
  test('the schema lists the public keys', () => {
    expect(APP_ENV_KEYS.length).toBeGreaterThan(0);
    expect(APP_ENV_KEYS.every((key) => key.startsWith('EXPO_PUBLIC_'))).toBe(true);
  });

  test.each(APP_ENV_KEYS)('%s is read with a literal process.env access', (key) => {
    expect(envSource).toContain(`${key}: process.env.${key},`);
  });
});
