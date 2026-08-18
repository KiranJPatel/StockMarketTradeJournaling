export type Role = "USER" | "SUPPORT" | "ADMIN";

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  twoFactorEnabled: boolean;
  emailVerified: boolean;
  createdAt: string;
}

export interface SignupInput {
  email: string;
  password: string;
  displayName: string;
}

export interface LoginInput {
  email: string;
  password: string;
  /** Required once the account has 2FA enabled; omitted on first factor. */
  totpCode?: string;
}

export interface AuthTokens {
  accessToken: string;
  /** Refresh token is set as an httpOnly cookie, never returned in JSON —
   * this field exists only to document that it's issued alongside. */
  refreshTokenIssued: true;
  expiresAt: string;
}

export interface TwoFactorSetup {
  secret: string;
  otpAuthUrl: string;
  /** Base64 PNG the client renders directly in an <img src>. */
  qrCodeDataUrl: string;
}

export interface TwoFactorRecoveryCodes {
  codes: string[];
}
