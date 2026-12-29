type AuthViewProps = {
  configured: boolean | undefined;
  message: string | null;
  username: string;
  password: string;
  bootstrapSecret: string;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onBootstrapSecretChange: (value: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
};

export function AuthView(props: AuthViewProps) {
  const isInitialSetup = props.configured === false;

  return (
    <main className="auth-shell">
      <div className="auth-panel">
        <div className="auth-brand">
          <span className="rail-brand-dot" aria-hidden="true" />
          <span>Short-form Analytics</span>
        </div>

        <h1>{isInitialSetup ? "Create local administrator" : "Sign in"}</h1>
        <p className="auth-lede">Private, read-only performance analytics for owned short-form channels.</p>

        <form className="auth-form" onSubmit={props.onSubmit}>
          <label className="form-field">
            <span>Username</span>
            <input
              value={props.username}
              onChange={(event) => props.onUsernameChange(event.target.value)}
              autoComplete="username"
              required
            />
          </label>
          <label className="form-field">
            <span>Password</span>
            <input
              type="password"
              value={props.password}
              onChange={(event) => props.onPasswordChange(event.target.value)}
              autoComplete={isInitialSetup ? "new-password" : "current-password"}
              required
            />
          </label>
          {isInitialSetup ? (
            <label className="form-field">
              <span>Bootstrap secret</span>
              <input
                type="password"
                value={props.bootstrapSecret}
                onChange={(event) => props.onBootstrapSecretChange(event.target.value)}
                autoComplete="off"
                required
              />
            </label>
          ) : null}
          {props.message ? <p className="inline-notice" role="status">{props.message}</p> : null}
          <button type="submit" className="btn btn-primary btn-block">
            {isInitialSetup ? "Create admin" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
