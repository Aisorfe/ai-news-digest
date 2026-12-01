// Совместимость с существующими внутренними импортами. Новый код использует auth/.
export {
  Authenticator as UsersAuthenticator,
  UnconfiguredAuthenticator as UnconfiguredUsersAuthenticator,
  AuthGuard as UsersAuthGuard,
  CurrentUser as CurrentUserIdentity,
  validateIdentity,
} from '../auth/auth';
