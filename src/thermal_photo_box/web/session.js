// The signed-in account, shared by the editor, account dialog and slots.
export const account = { auth: false, home: true, id: null, username: null, role: null };

const OFFLINE = "서버에 연결할 수 없습니다. 연결을 확인해 주세요.";
let pending = null;

async function fetchMe() {
  try {
    return await fetch("/api/me", { cache: "no-store" });
  } catch {
    throw Error(OFFLINE);
  }
}

export async function loadAccount() {
  const response = await fetchMe();
  if (response.status === 401) location.replace("/login");
  if (!response.ok) throw Error("Account unavailable");
  Object.assign(account, await response.json());
}

// Reject with the server's explanation, or return the successful response.
export async function request(url, options) {
  let response;
  try {
    response = await fetch(url, { cache: "no-store", ...options });
  } catch {
    throw Error(OFFLINE);
  }
  if (response.ok) return response;
  const details = await response.json().catch(() => ({}));
  throw Object.assign(Error(details.error || "요청을 처리하지 못했습니다."), {
    status: response.status,
  });
}

export function sendJson(url, data = {}) {
  return request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).then((response) => response.json());
}

// Call before sending work to the server. An expired login is renewed in place, so
// the work on screen survives. Resolves to true if the password had to be entered.
export async function ensureSession() {
  if (!account.auth) return false;
  const response = await fetchMe();
  if (response.status === 401) {
    await signInAgain();
    return true;
  }
  if (!response.ok) throw Error(OFFLINE);
  const me = await response.json();
  if (me.id !== account.id)
    throw Error("다른 계정으로 로그인되어 있습니다. 페이지를 새로고침하세요.");
  Object.assign(account, me);
  return false;
}

export function signInAgain() {
  pending ??= askPassword().finally(() => (pending = null));
  return pending;
}

function askPassword() {
  const dialog = document.getElementById("relogin-dialog");
  const form = dialog.querySelector("form");
  const output = dialog.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  form.reset();
  form.elements.username.value = account.username;
  output.textContent = "";
  submit.disabled = false;
  return new Promise((resolve, reject) => {
    let signedIn = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      output.textContent = "";
      try {
        await sendJson("/api/login", {
          username: account.username,
          password: form.elements.password.value,
        });
        signedIn = true;
        dialog.close();
      } catch (error) {
        output.textContent = error.message;
        submit.disabled = false;
      }
    };
    dialog.querySelector("[data-close]").onclick = () => dialog.close();
    dialog.addEventListener(
      "close",
      () => (signedIn ? resolve() : reject(Error("로그인이 필요합니다."))),
      { once: true },
    );
    dialog.showModal();
  });
}
