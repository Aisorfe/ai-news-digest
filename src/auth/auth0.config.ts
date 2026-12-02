export function readAuth0Config(config: Record<string, unknown>) {
  const domain = config.AUTH0_DOMAIN;
  const audience = config.AUTH0_AUDIENCE;
  if (
    typeof domain !== 'string' ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(
      domain,
    )
  ) {
    throw new Error('AUTH0_DOMAIN must be a hostname without protocol or path');
  }
  if (typeof audience !== 'string' || !audience.trim()) {
    throw new Error('AUTH0_AUDIENCE must be the Auth0 API identifier');
  }
  return {
    AUTH0_DOMAIN: domain.toLowerCase(),
    AUTH0_AUDIENCE: audience.trim(),
  };
}
