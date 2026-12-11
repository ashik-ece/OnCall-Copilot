import { saveToken, Unauthorized } from './api.ts';

export function Problem({ error, retry }: { error: Error; retry: () => void }) {
  if (!(error instanceof Unauthorized)) {
    return (
      <p className="problem">
        {error.message} <button onClick={retry}>Try again</button>
      </p>
    );
  }
  return (
    <form
      className="token"
      onSubmit={(event) => {
        event.preventDefault();
        saveToken(String(new FormData(event.currentTarget).get('token')));
        retry();
      }}
    >
      <label htmlFor="token">This page needs the value of WEB_API_TOKEN.</label>
      <input id="token" name="token" type="password" autoComplete="off" required />
      <button type="submit">Open</button>
    </form>
  );
}
