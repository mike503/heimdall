/* Settings page actions. */
async function api(method, url, body) {
  const res = await fetch('/api/admin' + url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function showError(err) {
  const box = document.getElementById('page-error');
  box.textContent = String(err.message || err);
  box.classList.remove('d-none');
  box.scrollIntoView({ block: 'nearest' });
}

const form = document.getElementById('check-form');
const checkUrl = (slug) => '/checks/' + encodeURIComponent(slug);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fd = new FormData(form);
  const number = (name) => (fd.get(name) === '' ? null : Number(fd.get(name)));
  const cron = fd.get('cron_expr').trim() || null;
  try {
    await api('PUT', checkUrl(fd.get('slug')), {
      name: fd.get('name'),
      kind: fd.get('kind') || 'job',
      tags: fd.get('tags'),
      period_s: cron ? null : number('period_s'),
      cron_expr: cron,
      tz: fd.get('tz') || 'UTC',
      grace_s: number('grace_s') ?? 3600,
      channels: fd.get('channels') || 'default',
      alert_on_warn: fd.get('alert_on_warn') === 'on',
    });
    location.reload();
  } catch (err) {
    showError(err);
  }
});

function fillForm(check) {
  for (const name of ['slug', 'name', 'kind', 'tags', 'period_s', 'cron_expr', 'tz', 'grace_s', 'channels']) {
    form.elements[name].value = check[name] ?? '';
  }
  form.elements.alert_on_warn.checked = Boolean(check.alert_on_warn);
  form.scrollIntoView({ behavior: 'smooth' });
}

document.querySelectorAll('[data-action]').forEach((button) => {
  button.addEventListener('click', async () => {
    const check = JSON.parse(button.closest('[data-check]').dataset.check);
    const action = button.dataset.action;
    try {
      if (action === 'edit') return fillForm(check);
      if (action === 'delete') {
        if (!confirm(`Delete ${check.slug} and its history?`)) return;
        await api('DELETE', checkUrl(check.slug));
      } else {
        await api('POST', `${checkUrl(check.slug)}/${action}`);
      }
      location.reload();
    } catch (err) {
      showError(err);
    }
  });
});

document.getElementById('token-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const fd = new FormData(event.target);
  try {
    const data = await api('POST', '/tokens', { role: fd.get('role'), host: fd.get('host') || null });
    const box = document.getElementById('token-result');
    box.querySelector('code').textContent = data.token;
    box.classList.remove('d-none');
  } catch (err) {
    showError(err);
  }
});

document.getElementById('test-alert-btn').addEventListener('click', async () => {
  try {
    await api('POST', '/test-alert');
    document.getElementById('alert-result').textContent = 'Queued. It is sent on the next collector cron run.';
  } catch (err) {
    showError(err);
  }
});

document.querySelectorAll('[data-revoke]').forEach((button) => {
  button.addEventListener('click', async () => {
    const id = button.dataset.revoke;
    if (!confirm(`Revoke token ${id.slice(0, 8)}…?`)) return;
    try {
      await api('DELETE', '/tokens/' + encodeURIComponent(id));
      location.reload();
    } catch (err) {
      showError(err);
    }
  });
});
