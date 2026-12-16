import { createContext, useContext, useEffect, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { currentUser } from '../api/authApi';
import type { User } from '../api/authApi';

export type { User };

// undefined = auth check in progress (loading), null = signed out, User = signed in.
type UserContextValue = {
  user: User | null | undefined;
  setUser: Dispatch<SetStateAction<User | null | undefined>>;
};

const UserContext = createContext<UserContextValue | undefined>(undefined);

export function useUser(): UserContextValue {
  // Always mounted under UserProvider (see App.tsx), so the context is never
  // actually undefined here; this cast keeps that contract explicit instead
  // of forcing every caller to guard against a case that can't happen.
  return useContext(UserContext) as UserContextValue;
}

// #312: delays between retries of a transient /auth/logged-in failure; the last one repeats.
const RETRY_DELAYS_MS = [500, 1500, 3500, 10000];

type UserProviderProps = {
  children: ReactNode;
};

function UserProvider({ children }: UserProviderProps) {
  // undefined = auth check in progress (loading)
  // null     = definitively logged out
  // User     = logged in
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout>;

    // #312: a thrown error is a transient failure (5xx/network), not a
    // definitive sign-out, so keep retrying; only a 200 answer sets signed-out.
    const attempt = async (attemptIndex: number) => {
      try {
        const signedInUser = await currentUser();
        if (!cancelled) setUser(signedInUser);
      } catch {
        if (cancelled) return;
        const delay = RETRY_DELAYS_MS[Math.min(attemptIndex, RETRY_DELAYS_MS.length - 1)];
        timeoutId = setTimeout(() => attempt(attemptIndex + 1), delay);
      }
    }
    attempt(0);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    }
  }, [])

  return (
    <UserContext.Provider value={{ user, setUser }}>
      {children}
    </UserContext.Provider>
  )
}

export default UserProvider;
