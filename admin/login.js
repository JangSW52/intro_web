const $ = id => document.getElementById(id);
const password = $('password');
const submit = $('submit');
const message = $('login-message');
const show = $('show-password');
show.addEventListener('click', () => {
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  show.textContent = visible ? '숨기기' : '표시';
  show.setAttribute('aria-pressed', String(visible));
  show.setAttribute('aria-label', visible ? '비밀번호 숨기기' : '비밀번호 표시');
});
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  message.hidden = true;
  try {
    const response = await fetch('/admin/api/login', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: {'Content-Type': 'application/json', 'X-Admin-Request': '1'},
      body: JSON.stringify({password: password.value})
    });
    password.value = '';
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '로그인에 실패했습니다.');
    location.replace('/admin/');
  } catch (error) {
    message.textContent = error.message || '서버 연결을 확인하세요.';
    message.hidden = false;
    password.focus();
  } finally {
    submit.disabled = false;
  }
});
$('theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
});
document.documentElement.dataset.theme = localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
