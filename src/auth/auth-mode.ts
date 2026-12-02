export function validateAuthMode(
  mode: unknown,
  environment: unknown,
): 'disabled' | 'mock' | 'auth0' {
  if (mode !== 'disabled' && mode !== 'mock' && mode !== 'auth0') {
    throw new Error('AUTH_MODE must be disabled, mock or auth0');
  }
  if (
    mode === 'mock' &&
    environment !== 'development' &&
    environment !== 'test'
  ) {
    throw new Error(
      'AUTH_MODE=mock is allowed only with NODE_ENV=development or test',
    );
  }
  return mode;
}
