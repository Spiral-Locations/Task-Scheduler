// ============================================================
// PhotoSync - Auth Service (Firebase, abstracted)
// ============================================================

import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCredential,
  GoogleAuthProvider,
  signOut,
  onAuthStateChanged,
  type Auth as FirebaseAuth,
  type User as FirebaseUser,
} from 'firebase/auth';
import { SettingsStore } from '../store/SettingsStore';
import type { User, AuthState, AuthProvider } from '../../shared/types';

interface SessionData {
  savedUser: User | null;
  savedEmail: string;
  savedPassword: string;
}

/**
 * AuthService abstracts Firebase Auth behind a clean interface.
 * This allows switching to another provider (Supabase, Auth0, custom)
 * by implementing the same public interface.
 */
export interface IAuthService {
  initialize(config: Record<string, string>): void;
  login(email: string, password: string): Promise<User>;
  loginWithGoogle(): Promise<User>;
  register(email: string, password: string): Promise<User>;
  logout(): Promise<void>;
  getCurrentUser(): User | null;
  getState(): AuthState;
  onAuthChanged(callback: (user: User | null) => void): () => void;
}

export class AuthService implements IAuthService {
  private app: FirebaseApp | null = null;
  private auth: FirebaseAuth | null = null;
  private currentUser: User | null = null;
  private sessionStore: SettingsStore<SessionData>;
  private state: AuthState = {
    user: null,
    isAuthenticated: false,
    isLoading: true,
    error: null,
  };

  constructor() {
    this.sessionStore = new SettingsStore<SessionData>({
      defaults: { savedUser: null, savedEmail: '', savedPassword: '' },
      name: 'photosync-session',
    });
  }

  initialize(config: Record<string, string>): void {
    this.app = initializeApp({
      apiKey: config.apiKey || process.env.FIREBASE_API_KEY,
      authDomain: config.authDomain || process.env.FIREBASE_AUTH_DOMAIN,
      projectId: config.projectId || process.env.FIREBASE_PROJECT_ID,
    });
    this.auth = getAuth(this.app);
  }

  /**
   * Try to restore session from saved credentials.
   */
  async restoreSession(): Promise<User | null> {
    this.ensureInitialized();
    const email = this.sessionStore.get('savedEmail');
    const password = this.sessionStore.get('savedPassword');
    if (!email || !password) {
      this.updateState({ isLoading: false });
      return null;
    }
    try {
      console.log('[AuthService] Restoring session for:', email);
      const user = await this.login(email, password);
      return user;
    } catch (err) {
      console.warn('[AuthService] Session restore failed:', (err as Error).message);
      this.clearSession();
      this.updateState({ isLoading: false });
      return null;
    }
  }

  private saveSession(email: string, password: string, user: User): void {
    this.sessionStore.set('savedUser', user);
    this.sessionStore.set('savedEmail', email);
    this.sessionStore.set('savedPassword', password);
  }

  private clearSession(): void {
    this.sessionStore.set('savedUser', null);
    this.sessionStore.set('savedEmail', '');
    this.sessionStore.set('savedPassword', '');
  }

  async login(email: string, password: string): Promise<User> {
    this.ensureInitialized();
    try {
      this.updateState({ isLoading: true, error: null });
      const credential = await signInWithEmailAndPassword(this.auth!, email, password);
      const user = this.mapFirebaseUser(credential.user, 'email');
      this.currentUser = user;
      this.updateState({ user, isAuthenticated: true, isLoading: false });
      this.saveSession(email, password, user);
      return user;
    } catch (err: any) {
      const error = err.message || 'Login failed';
      this.updateState({ isLoading: false, error });
      throw new Error(error);
    }
  }

  async loginWithGoogle(): Promise<User> {
    this.ensureInitialized();
    try {
      this.updateState({ isLoading: true, error: null });
      // In Electron, Google sign-in requires a custom flow:
      // 1. Open a BrowserWindow with Google OAuth URL
      // 2. Capture the auth code from redirect
      // 3. Exchange for Firebase credential
      // This is handled via the IPC bridge and a popup window
      throw new Error('Google login must be initiated via IPC bridge popup flow');
    } catch (err: any) {
      const error = err.message || 'Google login failed';
      this.updateState({ isLoading: false, error });
      throw new Error(error);
    }
  }

  /**
   * Complete Google sign-in after receiving the ID token
   * from the OAuth popup flow.
   */
  async completeGoogleLogin(idToken: string): Promise<User> {
    this.ensureInitialized();
    try {
      this.updateState({ isLoading: true, error: null });
      const credential = GoogleAuthProvider.credential(idToken);
      const result = await signInWithCredential(this.auth!, credential);
      const user = this.mapFirebaseUser(result.user, 'google');
      this.currentUser = user;
      this.updateState({ user, isAuthenticated: true, isLoading: false });
      return user;
    } catch (err: any) {
      const error = err.message || 'Google login failed';
      this.updateState({ isLoading: false, error });
      throw new Error(error);
    }
  }

  async register(email: string, password: string): Promise<User> {
    this.ensureInitialized();
    try {
      this.updateState({ isLoading: true, error: null });
      const credential = await createUserWithEmailAndPassword(this.auth!, email, password);
      const user = this.mapFirebaseUser(credential.user, 'email');
      this.currentUser = user;
      this.updateState({ user, isAuthenticated: true, isLoading: false });
      this.saveSession(email, password, user);
      return user;
    } catch (err: any) {
      const error = err.message || 'Registration failed';
      this.updateState({ isLoading: false, error });
      throw new Error(error);
    }
  }

  async logout(): Promise<void> {
    this.ensureInitialized();
    await signOut(this.auth!);
    this.currentUser = null;
    this.clearSession();
    this.updateState({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
    });
  }

  getCurrentUser(): User | null {
    return this.currentUser;
  }

  getState(): AuthState {
    return { ...this.state };
  }

  onAuthChanged(callback: (user: User | null) => void): () => void {
    this.ensureInitialized();
    const unsubscribe = onAuthStateChanged(this.auth!, (firebaseUser) => {
      if (firebaseUser) {
        const user = this.mapFirebaseUser(firebaseUser, this.detectProvider(firebaseUser));
        this.currentUser = user;
        this.updateState({ user, isAuthenticated: true, isLoading: false });
        callback(user);
      } else {
        this.currentUser = null;
        this.updateState({ user: null, isAuthenticated: false, isLoading: false });
        callback(null);
      }
    });
    return unsubscribe;
  }

  private ensureInitialized(): void {
    if (!this.auth) {
      throw new Error('AuthService not initialized. Call initialize() first.');
    }
  }

  private mapFirebaseUser(fbUser: FirebaseUser, provider: AuthProvider): User {
    return {
      uid: fbUser.uid,
      email: fbUser.email || '',
      displayName: fbUser.displayName,
      photoURL: fbUser.photoURL,
      provider,
    };
  }

  private detectProvider(fbUser: FirebaseUser): AuthProvider {
    const googleProvider = fbUser.providerData.find(
      (p) => p.providerId === 'google.com'
    );
    return googleProvider ? 'google' : 'email';
  }

  private updateState(partial: Partial<AuthState>): void {
    this.state = { ...this.state, ...partial };
  }
}
