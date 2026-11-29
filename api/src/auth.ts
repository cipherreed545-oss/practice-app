// Checks the signed token ("access token") the browser sends with each request.
//
// In AWS the token comes from Amazon Cognito. In local development it comes from the development
// login, signed with a key made fresh in memory each time the API starts. Both go through the same
// checks below; only the issuer and the key differ.
import { SignJWT, createRemoteJWKSet, generateKeyPair, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { CognitoSettings } from './config.ts';
import { isUuid } from './ids.ts';

export class AuthError extends Error {}

export interface TokenVerifier {
  /** Returns the user id (the token's `sub`), or throws AuthError. */
  verify(token: string): Promise<string>;
}

export interface VerifierOptions {
  issuer: string;
  clientId: string;
  key: JWTVerifyGetKey | CryptoKey;
}

export function createVerifier({ issuer, clientId, key }: VerifierOptions): TokenVerifier {
  const options = { issuer, algorithms: ['RS256'], requiredClaims: ['sub', 'exp'] };
  return {
    async verify(token) {
      let payload;
      try {
        ({ payload } = typeof key === 'function' ? await jwtVerify(token, key, options) : await jwtVerify(token, key, options));
      } catch {
        throw new AuthError('Token is not valid');
      }
      // Cognito issues ID tokens and access tokens from the same keys. Only access tokens are accepted.
      if (payload.token_use !== 'access') throw new AuthError('Not an access token');
      if (payload.client_id !== clientId) throw new AuthError('Token is for another app');
      if (!isUuid(payload.sub)) throw new AuthError('Token has no valid user id');
      return payload.sub.toLowerCase();
    },
  };
}

export function cognitoIssuer(c: CognitoSettings): string {
  return `https://cognito-idp.${c.region}.amazonaws.com/${c.userPoolId}`;
}

export function cognitoVerifier(c: CognitoSettings): TokenVerifier {
  const issuer = cognitoIssuer(c);
  return createVerifier({ issuer, clientId: c.clientId, key: createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)) });
}

export const DEV_ISSUER = 'urn:practice-app:local-dev';
export const DEV_CLIENT_ID = 'local-dev';
export const DEV_TOKEN_SECONDS = 8 * 60 * 60;

export interface DevAuth {
  verifier: TokenVerifier;
  sign(userId: string): Promise<string>;
}

export async function createDevAuth(): Promise<DevAuth> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  return {
    verifier: createVerifier({ issuer: DEV_ISSUER, clientId: DEV_CLIENT_ID, key: publicKey }),
    sign: (userId) =>
      new SignJWT({ token_use: 'access', client_id: DEV_CLIENT_ID })
        .setProtectedHeader({ alg: 'RS256' })
        .setSubject(userId)
        .setIssuer(DEV_ISSUER)
        .setIssuedAt()
        .setExpirationTime(`${DEV_TOKEN_SECONDS}s`)
        .sign(privateKey),
  };
}
