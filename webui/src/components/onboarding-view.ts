import { api } from '../api.ts';
import { escapeHtml } from '../markdown.ts';

export const renderOnboardingBanner = (
  container: HTMLElement,
  toast: (text: string) => void,
  onOpenModels: () => void,
): void => {
  const banner = document.createElement('section');
  banner.className = 'onboarding-card';
  banner.innerHTML = `
    <div class="onboarding-head">
      <h3>Welcome to MomongaCode</h3>
      <p>Connect a local server (Ollama, LM Studio, Apple <code>fm</code>, or Phollama), add an API key, or sign in explicitly to start chatting.</p>
    </div>
    <div class="action-row">
      <button type="button" class="btn btn-primary" id="onboard-detect">Detect local servers</button>
      <button type="button" class="btn" id="onboard-apikey">Add API key</button>
      <button type="button" class="btn" id="onboard-signin">Sign in (/login)</button>
      <button type="button" class="btn" id="onboard-models">Open Models</button>
    </div>
  `;
  container.prepend(banner);

  banner.querySelector('#onboard-detect')?.addEventListener('click', () => {
    void api.addModel('search').catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  banner.querySelector('#onboard-apikey')?.addEventListener('click', () => {
    void api.addModel('service').catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  banner.querySelector('#onboard-signin')?.addEventListener('click', () => {
    void api.loginModel().catch((err) => toast(err instanceof Error ? err.message : String(err)));
  });
  banner.querySelector('#onboard-models')?.addEventListener('click', () => onOpenModels());
  void escapeHtml;
};
