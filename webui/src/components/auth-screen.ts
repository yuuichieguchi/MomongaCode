import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderAuthScreen = (container: HTMLElement, onSuccess: () => Promise<void>): void => {
  container.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <h1>MomongaCode Web UI</h1>
        <p>Enter the access token shown in your terminal, or open the full URL with <code>#token=...</code> (or scan the LAN QR code).</p>
        <form id="auth-form" style="display:flex;flex-direction:column;gap:12px;">
          <input id="auth-token-input" class="input-field mono" type="password" autocomplete="off" placeholder="Access token" required />
          <div id="auth-error" class="entry-error hidden" style="padding:8px 10px;border-radius:8px;"></div>
          <button class="btn btn-primary" type="submit">Connect</button>
        </form>
      </div>
    </div>
  `;
  const form = container.querySelector('#auth-form') as HTMLFormElement;
  const input = container.querySelector('#auth-token-input') as HTMLInputElement;
  const errEl = container.querySelector('#auth-error') as HTMLElement;
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errEl.classList.add('hidden');
    try {
      await api.loginWithToken(input.value.trim());
      await onSuccess();
    } catch (error) {
      errEl.innerHTML = escapeHtml(error instanceof Error ? error.message : String(error));
      errEl.classList.remove('hidden');
    }
  });
};
