// Account dialog: who is signed in, sign-out, and the administrator's account list.
import { account, ensureSession, request, sendJson } from "./session.js";

const el = (id) => document.getElementById(id);
const STATUS = { pending: "설정 대기", active: "사용 중", disabled: "비활성" };
const ROLES = { admin: "관리자", family: "가족" };

function button(label, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function initAccount({ beforeSignOut, signOutFailed, clearWork }) {
  const dialog = el("account-dialog");
  const status = el("account-status");
  const linkBox = el("account-link");
  const linkValue = el("account-link-value");
  let working = false;

  function hideLink() {
    linkBox.hidden = true;
    linkValue.value = "";
  }

  function showLink(link, username) {
    el("account-link-name").textContent = username;
    linkValue.value = link;
    linkBox.hidden = false;
    linkBox.scrollIntoView({ block: "nearest" });
  }

  async function run(action) {
    if (working) return;
    working = true;
    status.textContent = "";
    try {
      await ensureSession();
      await action();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      working = false;
    }
  }

  async function listUsers() {
    const { users } = await (await request("/api/admin/users")).json();
    el("account-users").replaceChildren(
      ...users.map((user) => {
        const row = document.createElement("li");
        const name = document.createElement("strong");
        name.textContent = user.username;
        const state = document.createElement("span");
        let label = STATUS[user.status];
        if (user.status === "pending" && !user.linkValid) label += " · 링크 만료";
        state.textContent = `${ROLES[user.role]} · ${label}`;
        const actions = document.createElement("div");
        row.append(name, state, actions);
        if (user.role === "admin") return row;
        const change = (action) => sendJson(`/api/admin/users/${user.id}/${action}`);
        if (user.status === "disabled") {
          actions.append(
            button("다시 활성화", () =>
              run(async () => {
                await change("enable");
                await listUsers();
              }),
            ),
          );
          return row;
        }
        actions.append(
          button("재설정 링크", () => {
            const warning =
              user.status === "active"
                ? `${user.username} 계정의 현재 비밀번호와 로그인이 바로 해제됩니다.`
                : `${user.username} 계정의 이전 링크는 더 이상 쓸 수 없게 됩니다.`;
            if (!confirm(warning + " 새 링크를 만들까요?")) return;
            run(async () => {
              hideLink();
              showLink((await change("reset")).link, user.username);
              await listUsers();
            });
          }),
          button("비활성화", () => {
            if (!confirm(`${user.username} 계정을 비활성화할까요? 저장한 슬롯은 보관됩니다.`))
              return;
            run(async () => {
              hideLink();
              await change("disable");
              await listUsers();
            });
          }),
        );
        return row;
      }),
    );
  }

  el("account-open").onclick = () => {
    el("account-name").textContent = account.username;
    el("account-role").textContent = ROLES[account.role];
    el("account-admin").hidden = account.role !== "admin";
    status.textContent = "";
    hideLink();
    dialog.showModal();
    if (account.role === "admin") run(listUsers);
  };
  el("account-close").onclick = () => dialog.close();
  dialog.addEventListener("close", hideLink);

  el("account-create").onsubmit = (event) => {
    event.preventDefault();
    const input = event.target.elements.username;
    const username = input.value.trim();
    if (!username) return;
    run(async () => {
      hideLink();
      const { link } = await sendJson("/api/admin/users", { username });
      input.value = "";
      showLink(link, username);
      await listUsers();
    });
  };

  el("account-link-copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(linkValue.value);
      status.textContent = "링크를 복사했습니다.";
    } catch {
      linkValue.select();
      status.textContent = "링크를 길게 눌러 복사하세요.";
    }
  };

  el("logout").onclick = async () => {
    if (
      !confirm(
        "로그아웃하면 이 브라우저에서 편집 중인 작업이 지워집니다. 남기려면 먼저 슬롯에 저장하세요. 로그아웃할까요?",
      )
    )
      return;
    beforeSignOut();
    try {
      await sendJson("/api/logout").catch((error) => {
        // An expired login is already signed out.
        if (error.status !== 401) throw error;
      });
    } catch (error) {
      signOutFailed();
      status.textContent = error.message;
      return;
    }
    await clearWork().catch(() => {});
    location.replace("/login");
  };
}
