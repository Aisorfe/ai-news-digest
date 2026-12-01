export function validateAuthMode(
  mode: unknown,
  environment: unknown,
): 'disabled' | 'mock' {
  if (mode !== 'disabled' && mode !== 'mock') {
    throw new Error('AUTH_MODE must be disabled or mock');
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
