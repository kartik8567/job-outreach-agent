const form = document.getElementById('login');
const err = document.getElementById('err');
const input = document.getElementById('password');
form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  err.textContent = '';
  input.removeAttribute('aria-invalid');
  if (!input.value) { err.textContent = 'Enter your password'; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
  const btn = form.querySelector('button');
  btn.disabled = true;
  btn.textContent = 'Signing in...';
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ password: input.value }) });
    if (res.ok) { location.href = '/'; return; }
    err.textContent = res.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'That password is not right.';
    input.setAttribute('aria-invalid', 'true');
    input.select();
  } catch {
    err.textContent = 'Could not reach the app. Is it running?';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});
