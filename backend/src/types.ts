export type Role = 'fan' | 'admin'

export interface AuthUser {
  id: string
  email: string
  name: string
  role: Role
}

export interface AuthResult {
  token: string
  user: AuthUser
}

export interface SignupInput {
  email: string
  password: string
  name: string
}

export interface LoginInput {
  email: string
  password: string
}

export interface AuthService {
  signup(input: SignupInput): Promise<AuthResult>
  login(input: LoginInput): Promise<AuthResult>
  verifyToken(token: string): Promise<AuthUser | null>
}

export class AppError extends Error {
  readonly statusCode: number

  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser
    }
  }
}
