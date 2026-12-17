// Branchement iPhone : la page parle à GitHub au lieu du serveur du Mac.
// La clé reste dans le stockage de ce navigateur et n'est envoyée qu'à api.github.com.
'use strict';
(() => {
  const read = () => { try { return JSON.parse(localStorage.getItem('cap')) || null; } catch { return null; } };
  const saved = read();
  if (saved) {
    window.backend = createBackend(saved);
    return;
  }
  const form = document.createElement('form');
  form.id = 'setup';
  form.innerHTML = `<h1>Cap</h1>
    <label>Dépôt des tâches<input name="repo" placeholder="compte/depot" autocapitalize="off" autocorrect="off" required></label>
    <label>Clé GitHub<input name="token" type="password" autocomplete="off" required></label>
    <p>La clé reste sur ce téléphone.</p><button>Se connecter</button><p role="alert"></p>`;
  form.onsubmit = async e => {
    e.preventDefault();
    const config = {repo: form.repo.value.trim(), token: form.token.value.trim()};
    const alert = form.querySelector('[role=alert]');
    if (!/^[\w.-]+\/[\w.-]+$/.test(config.repo)) return void (alert.textContent = 'Format attendu : compte/depot');
    alert.textContent = 'Connexion…';
    try {
      await createBackend(config)('/api/state');
      localStorage.setItem('cap', JSON.stringify(config));
      location.reload();
    } catch (err) { alert.textContent = err instanceof TypeError ? 'Pas de réseau' : err.message; }
  };
  document.body.append(form);
  window.backend = () => new Promise(() => {});  // rien à charger avant la connexion
})();
