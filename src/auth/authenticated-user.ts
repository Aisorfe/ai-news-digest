// Identity, полученная после проверки серверным auth-адаптером.
export interface AuthenticatedUser {
  iss: string;
  sub: string;
  email?: string;
}
