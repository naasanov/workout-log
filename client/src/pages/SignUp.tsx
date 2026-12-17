import { useState, useEffect } from "react";
import type { FormEvent } from "react";
import { useUser } from "../context/UserProvider";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import Header from "../components/Header";
import styles from "../styles/Authentication.module.scss";
import { signup } from "../api/authApi";
import clientApi from "../api/clientApi";
import useDocumentTitle from "../hooks/useDocumentTitle";
import { isAxiosError } from "axios";

function SignIn() {
  useDocumentTitle("Sign Up · Peak"); // #236: unique per-page tab title
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailMessage, setEmailMessage] = useState<string | null>(null);
  const [pwdMessage, setPwdMessage] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const [inviteCode, setInviteCode] = useState(searchParams.get("invite") ?? "");
  const [inviteMessage, setInviteMessage] = useState<string | null>(null);
  const [message, setMessage] = useState("")
  const { setUser } = useUser();
  const navigate = useNavigate();

  useEffect(() => {
    if (email.trim() !== "") {
      setEmailMessage(null);
    }
    if (password.trim() !== "") {
      setPwdMessage(null);
    }
    if (inviteCode.trim() !== "") {
      setInviteMessage(null);
    }
  }, [email, password, inviteCode])

  const validateEmail = () => {
    if (email.trim() === "") {
      setEmailMessage("Please enter an email");
      return false;
    }
    else if (!/^[\w-.]+@([\w-]+\.)+[\w-]{2,4}$/.test(email)) {
      setEmailMessage("Please enter a valid email");
      return false;
    }
    return true;
  }

  /** Password requirements:
   * - At least 8 characters
   * - At least one uppercase letter
   * - At least one lowercase letter
   * - At least one number
   * - At lesat one symbol
   */
  const validatePassword = () => {
    let msg = null;
    if (password.trim() === "") {
      msg = "Please enter a password";
    }
    else if (password.trim().length < 8) {
      msg = "Password must be at least 8 characters";
    }
    else if (!/[A-Z]/.test(password)) {
      msg = "Password must include an uppercase letter";
    }
    else if (!/[a-z]/.test(password)) {
      msg = "Password must include a lowercase letter";
    }
    else if (!/\d/.test(password)) {
      msg = "Password must include a number";
    }
    else if (!/[^\w\s]/.test(password)) {
      msg = "Password must include a symbol";
    }
    if (msg !== null) {
      setPwdMessage(msg);
      return false;
    }
    return true;
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMessage("");

    const emailValid = validateEmail();
    const passwordValid = validatePassword();
    const inviteValid = inviteCode.trim() !== "";
    if (!inviteValid) setInviteMessage("Please enter an invite code");
    if (!emailValid || !passwordValid || !inviteValid) {
      return;
    }

    let res;
    try {
      await signup(email, password, inviteCode.trim());
      res = await clientApi.get('/users')
    }
    catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) {
        return setMessage('Account with this email already exists')
      }
      if (isAxiosError(error) && error.response?.status === 400 && error.response.data?.fieldErrors?.inviteCode) {
        return setInviteMessage(error.response.data.fieldErrors.inviteCode);
      }
      else {
        return setMessage("Internal Server Error");
      }
    }

    setUser(res.data.data);
    navigate('/');
  }

  return (
    <>
      {/* Explicit undefined: Header.tsx has no defaults for these nav-drawer
          props, so its inferred type requires them even though SignUp, with
          no drawer of its own, always renders it uncontrolled. */}
      <Header
        drawerOpen={undefined}
        onDrawerOpenChange={undefined}
        editMode={undefined}
        onEditModeChange={undefined}
      />
      <div className={styles.signin}>
        <span>Make an account</span>
        <div>
          <form onSubmit={handleSubmit}>
            <div className={styles.input}>
              <label htmlFor="email">Email</label>
              <input
                className={emailMessage ? styles.error : undefined}
                value={email}
                onChange={e => setEmail(e.target.value)}
                type="text"
                id="email"
                name="email"
                autoComplete="username"
              />
              {emailMessage && <span>{emailMessage}</span>}
            </div>
            <div className={styles.input}>
              <label htmlFor="password">Password</label>
              <input
                className={pwdMessage ? styles.error : undefined}
                value={password}
                onChange={e => setPassword(e.target.value)}
                type="password"
                id="password"
                name="password"
                autoComplete="new-password"
              />
              {pwdMessage && <span>{pwdMessage}</span>}
            </div>
            <div className={styles.input}>
              <label htmlFor="inviteCode">Invite code</label>
              <input
                className={inviteMessage ? styles.error : undefined}
                value={inviteCode}
                onChange={e => setInviteCode(e.target.value)}
                type="text"
                id="inviteCode"
                name="inviteCode"
                autoComplete="off"
                autoCapitalize="characters"
              />
              {inviteMessage && <span>{inviteMessage}</span>}
            </div>
            <div className={styles.message}>
              <span>{message}</span>
            </div>
            <div className={styles.button}>
              <button type="submit">Sign Up</button>
              <span>Already have an account? <Link to='/sign-in'>Sign In</Link></span>
            </div>
          </form>
          <p><Link to="/privacy">Privacy</Link></p>
        </div>
      </div>
    </>
  )
}

export default SignIn;
