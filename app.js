const ADMIN_TOKEN_KEY = "deplorix_admin_token";

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function showError(element, message) {
  element.textContent = message;
  element.classList.remove("hidden");
}

function hideError(element) {
  element.textContent = "";
  element.classList.add("hidden");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function initPaymentPage() {
  const form = document.querySelector("#paymentForm");
  const proofFile = document.querySelector("#proofFile");
  const uploadBox = document.querySelector("#uploadBox");
  const proofPreview = document.querySelector("#proofPreview");
  const proofImage = document.querySelector("#proofImage");
  const proofName = document.querySelector("#proofName");
  const formError = document.querySelector("#formError");
  const gatewayStatus = document.querySelector("#gatewayStatus");
  const submitButton = document.querySelector("#submitButton");
  const copyUpiButton = document.querySelector("#copyUpiButton");
  const upiCopyStatus = document.querySelector("#upiCopyStatus");
  const upiPayLink = document.querySelector("#upiPayLink");
  const gpayLink = document.querySelector("#gpayLink");
  const phonepeLink = document.querySelector("#phonepeLink");
  const paytmLink = document.querySelector("#paytmLink");
  const downloadQrLink = document.querySelector("#downloadQrLink");
  const upiQrImage = document.querySelector("#upiQrImage");
  const upiQrPlaceholder = document.querySelector("#upiQrPlaceholder");
  const linkToken = new URLSearchParams(window.location.search).get("token");
  let proofData = "";
  let proofFilename = "";
  let config = null;

  document.querySelector("#year").textContent = String(new Date().getFullYear());

  function updateProgress() {
    const requiredInputs = [...form.querySelectorAll("[required]:not([type=checkbox])")];
    const completed = requiredInputs.filter((input) => String(input.value || "").trim()).length
      + (proofData ? 1 : 0)
      + (form.elements.declaration.checked ? 1 : 0);
    const total = requiredInputs.length + 2;
    const percent = Math.round((completed / total) * 100);
    document.querySelector("#progressValue").textContent = `${percent}%`;
    document.querySelector("#progressBar").style.width = `${percent}%`;
  }

  function clearProof() {
    proofFile.value = "";
    proofData = "";
    proofFilename = "";
    proofPreview.classList.add("hidden");
    uploadBox.classList.remove("hidden");
    updateProgress();
  }

  async function copyUpiId() {
    if (!config?.upiId) return;
    try {
      await navigator.clipboard.writeText(config.upiId);
      upiCopyStatus.textContent = `Copied ${config.upiId}. Paste it in your UPI app and pay ₹${config.amount}.`;
    } catch {
      upiCopyStatus.textContent = `UPI ID: ${config.upiId} — enter this in your UPI app and pay ₹${config.amount}.`;
    }
    upiCopyStatus.classList.remove("hidden");
  }

  async function loadConfig() {
    if (!linkToken) {
      showError(formError, "Open the personal payment link sent to you by the admissions team.");
      return;
    }
    try {
      config = await requestJson(`/api/payment-links/${encodeURIComponent(linkToken)}`);
      document.querySelector("#amountDisplay").textContent = `₹${config.amount}`;
      document.querySelector("#payeeNameDisplay").textContent = config.payeeName;
      document.querySelector("#upiIdDisplay").textContent = config.upiId;
      copyUpiButton.disabled = false;
      const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (isIos) {
        gpayLink.href = config.gpayUri;
        phonepeLink.href = config.phonepeUri;
        paytmLink.href = config.paytmUri;
        gpayLink.classList.remove("hidden");
        phonepeLink.classList.remove("hidden");
        paytmLink.classList.remove("hidden");
      } else {
        upiPayLink.href = config.upiUri;
        upiPayLink.classList.remove("hidden");
      }
      if (config.qrDataUrl) {
        upiQrImage.src = config.qrDataUrl;
        upiQrImage.classList.remove("hidden");
        upiQrPlaceholder.classList.add("hidden");
        downloadQrLink.href = config.qrDataUrl;
        downloadQrLink.classList.remove("hidden");
      }
      submitButton.disabled = false;
    } catch (error) {
      showError(formError, `Payment details could not be loaded: ${error.message}`);
    }
  }

  const params = new URLSearchParams(window.location.search);
  ["fullName", "email", "phone", "college", "degreeBranch", "currentSemester", "gradYear", "track", "batchDate"]
    .forEach((name) => {
      const value = params.get(name);
      if (value && form.elements[name]) form.elements[name].value = value;
    });

  form.addEventListener("input", updateProgress);
  form.addEventListener("change", updateProgress);
  copyUpiButton.addEventListener("click", copyUpiId);

  proofFile.addEventListener("change", () => {
    const file = proofFile.files?.[0];
    if (!file) return;
    const isImageFile = file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
    if (!isImageFile) {
      clearProof();
      showError(formError, "Please upload an image file for your payment screenshot.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      clearProof();
      showError(formError, "The screenshot must be 5 MB or smaller.");
      return;
    }
    proofFilename = file.name;
    const reader = new FileReader();
    reader.onload = () => {
      proofData = String(reader.result);
      proofName.textContent = proofFilename;
      proofImage.src = proofData;
      uploadBox.classList.add("hidden");
      proofPreview.classList.remove("hidden");
      hideError(formError);
      updateProgress();
    };
    reader.onerror = () => showError(formError, "The screenshot could not be read. Please choose it again.");
    reader.readAsDataURL(file);
  });

  document.querySelector("#removeProof").addEventListener("click", clearProof);

  form.addEventListener("reset", () => {
    window.setTimeout(() => {
      clearProof();
      hideError(formError);
      gatewayStatus.classList.add("hidden");
      updateProgress();
    }, 0);
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    hideError(formError);
    if (!config) {
      showError(formError, "Payment settings are unavailable. Please try again later.");
      return;
    }
    if (!form.reportValidity()) return;
    if (!proofData) {
      showError(formError, "Please upload your UPI payment screenshot before submitting.");
      document.querySelector("#uploadBox").closest(".form-section").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!form.elements.declaration.checked) {
      showError(formError, "Please confirm the declaration before submitting.");
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Submitting…";
    gatewayStatus.textContent = "Uploading your payment screenshot and saving your enrollment…";
    gatewayStatus.classList.remove("hidden");
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const submitted = await requestJson("/api/payments/submit", {
        method: "POST",
        body: JSON.stringify({
          ...data,
          linkToken,
          declaration: form.elements.declaration.checked,
          proofData,
          proofName: proofFilename
        })
      });
      document.querySelector("#successId").textContent = submitted.id;
      document.querySelector("#successName").textContent = data.fullName;
      document.querySelector("#successAmount").textContent = `₹${submitted.amount}`;
      document.querySelector("#successGatewayId").textContent = submitted.utr && submitted.utr !== "Not provided"
        ? submitted.utr
        : "Screenshot submitted";
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      window.history.replaceState({}, "", cleanUrl);
      form.classList.add("hidden");
      document.querySelector(".progress-panel").classList.add("hidden");
      document.querySelector(".card-intro").classList.add("hidden");
      document.querySelector("#successView").classList.remove("hidden");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      showError(formError, error.message);
      gatewayStatus.classList.add("hidden");
      submitButton.disabled = false;
      submitButton.innerHTML = 'Submit Payment Proof <span aria-hidden="true">→</span>';
    }
  });

  document.querySelector("#clearForm").addEventListener("click", () => {
    window.setTimeout(() => {
      hideError(formError);
      gatewayStatus.classList.add("hidden");
      updateProgress();
    }, 0);
  });

  submitButton.disabled = true;
  loadConfig();
  updateProgress();
}

function initAdminPage() {
  const loginCard = document.querySelector("#loginCard");
  const dashboard = document.querySelector("#dashboard");
  const loginForm = document.querySelector("#loginForm");
  const loginError = document.querySelector("#loginError");
  const list = document.querySelector("#paymentList");
  const search = document.querySelector("#paymentSearch");
  const dialog = document.querySelector("#reviewDialog");
  const closeDialog = document.querySelector("#closeDialog");
  const paymentCount = document.querySelector("#paymentCount");
  const upiSettingsForm = document.querySelector("#upiSettingsForm");
  const upiIdInput = document.querySelector("#upiIdInput");
  const payeeNameInput = document.querySelector("#payeeNameInput");
  const saveUpiButton = document.querySelector("#saveUpiButton");
  const upiError = document.querySelector("#upiError");
  const upiSaveStatus = document.querySelector("#upiSaveStatus");
  const paymentLinkForm = document.querySelector("#paymentLinkForm");
  const paymentLinkError = document.querySelector("#linkError");
  const createLinkButton = document.querySelector("#createLinkButton");
  const generatedLink = document.querySelector("#generatedLink");
  const generatedLinkUrl = document.querySelector("#generatedLinkUrl");
  const linkStatus = document.querySelector("#linkStatus");
  let payments = [];
  let selectedId = null;

  function showLogin() {
    dashboard.classList.add("hidden");
    loginCard.classList.remove("hidden");
  }

  function showDashboard() {
    loginCard.classList.add("hidden");
    dashboard.classList.remove("hidden");
  }

  async function loadUpiSettings() {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) return;
    try {
      const config = await requestJson("/api/admin/upi", {
        headers: { Authorization: `Bearer ${token}` }
      });
      upiIdInput.value = config.upiId || "";
      payeeNameInput.value = config.payeeName || "DeploriX Technologies";
    } catch (error) {
      if (error.status !== 401) {
        showError(upiError, error.message);
      }
    }
  }

  async function saveUpiSettings(event) {
    event.preventDefault();
    hideError(upiError);
    upiSaveStatus.classList.add("hidden");
    saveUpiButton.disabled = true;
    saveUpiButton.textContent = "Saving…";
    try {
      const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
      const saved = await requestJson("/api/admin/upi", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          upiId: upiIdInput.value,
          payeeName: payeeNameInput.value
        })
      });
      upiIdInput.value = saved.upiId;
      payeeNameInput.value = saved.payeeName;
      upiSaveStatus.textContent = `Saved! Students will pay to ${saved.upiId} (${saved.payeeName}).`;
      upiSaveStatus.classList.remove("hidden");
    } catch (error) {
      if (error.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        showLogin();
        return;
      }
      showError(upiError, error.message);
    } finally {
      saveUpiButton.disabled = false;
      saveUpiButton.textContent = "Save UPI";
    }
  }

  async function loadPayments() {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    showDashboard();
    list.innerHTML = '<div class="empty-state">Loading submitted payments…</div>';
    try {
      const result = await requestJson("/api/admin/payments", {
        headers: { Authorization: `Bearer ${token}` }
      });
      payments = result.payments;
      showDashboard();
      render();
      void loadUpiSettings();
    } catch (error) {
      if (error.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        showLogin();
        showError(loginError, error.message || "Your session expired. Please sign in again.");
        return;
      }
      list.innerHTML = `<div class="empty-state">${escapeHtml(error.message)} <button id="retryLoad" class="clear-button" type="button">Retry</button></div>`;
      document.querySelector("#retryLoad")?.addEventListener("click", loadPayments);
    }
  }

  async function login(event) {
    event.preventDefault();
    hideError(loginError);
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    const password = document.querySelector("#adminPassword").value;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Signing in…";
    }
    try {
      const result = await requestJson("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ password })
      });
      sessionStorage.setItem(ADMIN_TOKEN_KEY, result.token);
      loginForm.reset();
      await loadPayments();
    } catch (error) {
      showError(loginError, error.message);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Sign in";
      }
    }
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const visible = payments.filter((payment) =>
      !query || [payment.id, payment.fullName, payment.email, payment.phone, payment.utr, payment.upiId, payment.status]
        .some((value) => String(value || "").toLowerCase().includes(query))
    );
    paymentCount.textContent = `${visible.length} payment${visible.length === 1 ? "" : "s"}`;
    if (!visible.length) {
      list.innerHTML = '<div class="empty-state">No submitted payments found.</div>';
      return;
    }
    list.innerHTML = visible.map((payment) => `
      <article class="payment-row">
        <div>
          <strong>${escapeHtml(payment.fullName)} <span class="status-badge ${payment.status.toLowerCase()}">${escapeHtml(payment.status)}</span></strong>
          <p>₹${escapeHtml(payment.amount)} · ${escapeHtml(payment.paymentMethod || "UPI")} · UTR: ${escapeHtml(payment.utr || payment.razorpayPaymentId || "Screenshot")}</p>
        </div>
        <button class="review-button" type="button" data-id="${escapeHtml(payment.id)}">Review enrollment →</button>
      </article>
    `).join("");
    list.querySelectorAll(".review-button").forEach((button) => {
      button.addEventListener("click", () => openReview(button.dataset.id));
    });
  }

  async function openReview(id) {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    try {
      const result = await requestJson(`/api/admin/payments/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const payment = result.payment;
      selectedId = payment.id;
      const proofImage = document.querySelector("#reviewImage");
      const noProofMessage = document.querySelector("#noProofMessage");
      proofImage.src = payment.proofData || "";
      proofImage.classList.toggle("hidden", !payment.proofData);
      noProofMessage.classList.toggle("hidden", Boolean(payment.proofData));
      document.querySelector("#reviewDetails").innerHTML = `
        <div class="detail"><span>Student</span><strong>${escapeHtml(payment.fullName)}</strong></div>
        <div class="detail"><span>Email / Phone</span><strong>${escapeHtml(payment.email)} · ${escapeHtml(payment.phone)}</strong></div>
        <div class="detail"><span>Date of birth / location</span><strong>${escapeHtml(payment.dob)} · ${escapeHtml(payment.cityState)}</strong></div>
        <div class="detail"><span>College / degree</span><strong>${escapeHtml(payment.college)} · ${escapeHtml(payment.degreeBranch)}</strong></div>
        <div class="detail"><span>Semester / graduation</span><strong>${escapeHtml(payment.currentSemester)} · ${escapeHtml(payment.gradYear)}</strong></div>
        <div class="detail"><span>Track / batch</span><strong>${escapeHtml(payment.track)} · ${escapeHtml(payment.batchDate)}</strong></div>
        <div class="detail"><span>UPI ID / UTR</span><strong>${escapeHtml(payment.upiId || "Direct UPI")} · ${escapeHtml(payment.utr || payment.razorpayPaymentId || "Not provided")}</strong></div>
        <div class="detail"><span>Amount / submission status</span><strong>₹${escapeHtml(payment.amount)} · ${escapeHtml(payment.paymentStatus)}</strong></div>
        <div class="review-actions">
          <button id="rejectPayment" class="decision-button reject-button" type="button">Reject</button>
          <button id="approvePayment" class="decision-button approve-button" type="button">Approve</button>
        </div>
      `;
      document.querySelector("#approvePayment").addEventListener("click", () => updateStatus("Approved"));
      document.querySelector("#rejectPayment").addEventListener("click", () => updateStatus("Rejected"));
      dialog.showModal();
    } catch (error) {
      if (error.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        dialog.close();
        showLogin();
      } else {
        window.alert(error.message);
      }
    }
  }

  async function updateStatus(status) {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    try {
      await requestJson(`/api/admin/payments/${encodeURIComponent(selectedId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status })
      });
      dialog.close();
      await loadPayments();
    } catch (error) {
      window.alert(error.message);
    }
  }

  async function createPaymentLink(event) {
    event.preventDefault();
    hideError(paymentLinkError);
    generatedLink.classList.add("hidden");
    createLinkButton.disabled = true;
    createLinkButton.textContent = "Generating…";
    try {
      const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
      const result = await requestJson("/api/admin/payment-links", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount: Number(document.querySelector("#linkAmount").value) })
      });
      const url = new URL("/payment", window.location.origin);
      url.searchParams.set("token", result.token);
      generatedLinkUrl.value = url.toString();
      linkStatus.textContent = `₹${result.amount} is fixed on this link. It can only be paid once; send it to the intended student.`;
      generatedLink.classList.remove("hidden");
    } catch (error) {
      if (error.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        showLogin();
      }
      showError(paymentLinkError, error.message);
    } finally {
      createLinkButton.disabled = false;
      createLinkButton.textContent = "Generate link";
    }
  }

  async function copyPaymentLink() {
    try {
      await navigator.clipboard.writeText(generatedLinkUrl.value);
      linkStatus.textContent = "Payment link copied. Share it with the intended student.";
    } catch {
      generatedLinkUrl.focus();
      generatedLinkUrl.select();
      linkStatus.textContent = "Could not copy automatically. The link is selected so you can copy it manually.";
    }
  }

  loginForm.addEventListener("submit", login);
  upiSettingsForm.addEventListener("submit", saveUpiSettings);
  paymentLinkForm.addEventListener("submit", createPaymentLink);
  document.querySelector("#copyLinkButton").addEventListener("click", copyPaymentLink);
  search.addEventListener("input", render);
  document.querySelector("#refreshPayments").addEventListener("click", loadPayments);
  document.querySelector("#signOut").addEventListener("click", () => {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    payments = [];
    showLogin();
  });
  closeDialog.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  if (sessionStorage.getItem(ADMIN_TOKEN_KEY)) loadPayments();
  else showLogin();
}

document.addEventListener("DOMContentLoaded", () => {
  if (document.body.dataset.page === "payment") initPaymentPage();
  if (document.body.dataset.page === "admin") initAdminPage();
});
