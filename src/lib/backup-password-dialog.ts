let active = false;

export function requestBackupPassword(mode: "create" | "restore"): Promise<string | null> {
  if (active) return Promise.resolve(null);
  const creating = mode === "create";
  const dialog = document.createElement("dialog");
  dialog.className = "backup-password-dialog";
  dialog.setAttribute("aria-labelledby", "backup-password-title");
  const form = document.createElement("form");
  const title = document.createElement("h2");
  title.id = "backup-password-title";
  title.textContent = creating ? "백업 암호 설정" : "백업 암호 입력";
  const description = document.createElement("p");
  description.textContent = creating ? "12자 이상의 암호를 사용하세요. 암호를 잊으면 이 백업 파일을 복원할 수 없어요." : "이 백업을 저장할 때 정한 암호를 입력하세요.";
  const addInput = (text: string, autoComplete: "new-password" | "current-password") => {
    const label = document.createElement("label");
    label.append(text);
    const field = document.createElement("input");
    field.type = "password";
    field.autocomplete = autoComplete;
    field.required = true;
    field.autocapitalize = "off";
    field.spellcheck = false;
    if (creating) field.minLength = 12;
    label.append(field);
    form.append(label);
    return field;
  };
  form.append(title, description);
  const password = addInput("암호", creating ? "new-password" : "current-password");
  const confirmation = creating ? addInput("암호 확인", "new-password") : undefined;
  const actions = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "취소";
  const proceed = document.createElement("button");
  proceed.type = "submit";
  proceed.textContent = creating ? "암호화해 저장" : "계속";
  actions.append(cancel, proceed);
  form.append(actions);
  dialog.append(form);
  let result: string | null = null;
  const previouslyFocused = document.activeElement;
  return new Promise((resolve, reject) => {
    dialog.addEventListener("close", () => {
      active = false;
      password.value = "";
      if (confirmation) confirmation.value = "";
      dialog.remove();
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
      resolve(result);
    }, { once: true });
    cancel.addEventListener("click", () => dialog.close());
    confirmation?.addEventListener("input", () => confirmation.setCustomValidity(""));
    password.addEventListener("input", () => {
      password.setCustomValidity("");
      confirmation?.setCustomValidity("");
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (creating && password.value.trim().length < 12) {
        password.setCustomValidity("양 끝 공백을 빼고 12자 이상 입력하세요.");
        password.reportValidity();
        return;
      }
      if (confirmation && confirmation.value !== password.value) {
        confirmation.setCustomValidity("위에 입력한 암호와 다릅니다.");
        confirmation.reportValidity();
        return;
      }
      result = password.value;
      dialog.close();
    });
    try {
      document.body.append(dialog);
      dialog.showModal();
      active = true;
      password.focus();
    } catch (error) {
      dialog.remove();
      reject(error);
    }
  });
}
