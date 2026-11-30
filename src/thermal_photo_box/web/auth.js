// Sign-in and password setup pages. These are the only pages shown without a login.
const el = (id) => document.getElementById(id);
const message = (text = "") => (el("message").textContent = text);

async function send(url, data) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  } catch {
    throw Error("서버에 연결할 수 없습니다. 연결을 확인해 주세요.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || "요청을 처리하지 못했습니다.");
  return result;
}

function submitting(form, action) {
  form.onsubmit = async (event) => {
    event.preventDefault();
    const control = form.querySelector("button");
    if (control.disabled) return;
    control.disabled = true;
    message();
    try {
      await action(form.elements);
      location.replace("/");
    } catch (error) {
      message(error.message);
      control.disabled = false;
    }
  };
}

const login = el("login-form");
if (login) {
  submitting(login, ({ username, password }) =>
    send("/api/login", { username: username.value, password: password.value }),
  );
  fetch("/api/me", { cache: "no-store" }).then((response) => {
    if (response.ok) location.replace("/");
  });
}

const setup = el("setup-form");
if (setup) {
  const code = location.hash.slice(1);
  submitting(setup, ({ password, confirm }) => {
    if (password.value !== confirm.value) throw Error("두 비밀번호가 서로 다릅니다.");
    return send("/api/setup", { code, password: password.value });
  });
  // Looking the link up does not use it, so previews and reloads are harmless.
  const check = async () => {
    setup.hidden = true;
    if (!code) return message("관리자에게 받은 설정 링크 전체를 열어 주세요.");
    try {
      const { username } = await send("/api/setup/check", { code });
      el("setup-name").textContent = username;
      el("setup-username").value = username;
      setup.hidden = false;
      message();
    } catch (error) {
      message(error.message);
    }
  };
  check();
  window.addEventListener("hashchange", () => location.reload());
}
