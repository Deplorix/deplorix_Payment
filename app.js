const ADMIN_TOKEN_KEY = "deplorix_admin_token";
let razorpayCheckoutPromise;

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

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve();
  if (razorpayCheckoutPromise) return razorpayCheckoutPromise;
  razorpayCheckoutPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => {
      if (window.Razorpay) resolve();
      else {
        razorpayCheckoutPromise = null;
        reject(new Error("Razorpay Checkout did not initialize."));
      }
    };
    script.onerror = () => {
      razorpayCheckoutPromise = null;
      reject(new Error("Could not load Razorpay Checkout. Check your internet connection."));
    };
    document.head.appendChild(script);
  });
  return razorpayCheckoutPromise;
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
  const linkToken = new URLSearchParams(window.location.search).get("token");
  let proofData = "";
  let proofFilename = "";
  let config = null;
  let currentOrder = null;
  let paymentResponse = null;
  let checkout = null;
  let paymentCompleted = false;
  let paymentStatusTimer = null;
  let paymentStatusDeadline = 0;
  let checkingPaymentStatus = false;
  let checkoutAttemptResolved = false;

  document.querySelector("#year").textContent = String(new Date().getFullYear());

  function updateProgress() {
    const requiredInputs = [...form.querySelectorAll("[required]:not([type=checkbox])")];
    const completed = requiredInputs.filter((input) => String(input.value || "").trim()).length
      + (form.elements.declaration.checked ? 1 : 0);
    const total = requiredInputs.length + 1;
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
    if (paymentCompleted) {
      submitButton.disabled = true;
      submitButton.textContent = "Upload screenshot to submit";
    }
  }

  function finishCheckout(response) {
    if (paymentResponse) return;
    paymentResponse = response;
    paymentCompleted = true;
    checkoutAttemptResolved = true;
    window.clearTimeout(paymentStatusTimer);
    if (checkout) checkout.close();
    const pendingKey = `deplorix_pending_${currentOrder.submissionId}`;
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "{}");
      sessionStorage.setItem(pendingKey, JSON.stringify({ ...pending, paymentResponse }));
    } catch {
      // Session storage may be unavailable; continue on this page.
    }
    document.querySelector("#clearForm").disabled = true;
    form.querySelectorAll("input:not(#proofFile), select").forEach((input) => { input.disabled = true; });
    if (proofData) {
      gatewayStatus.textContent = "Payment completed. Your screenshot is attached—click Submit to finish.";
      gatewayStatus.classList.remove("hidden");
      submitButton.disabled = false;
      submitButton.textContent = "Submit";
    } else {
      gatewayStatus.textContent = "Payment completed. Upload your payment screenshot below, then click Submit.";
      gatewayStatus.classList.remove("hidden");
      submitButton.disabled = true;
      submitButton.textContent = "Upload screenshot to submit";
      document.querySelector("#uploadBox").closest(".form-section").scrollIntoView({ behavior: "smooth", block: "center" });
      proofFile.focus({ preventScroll: true });
    }
  }

  async function checkCapturedPayment() {
    if (!currentOrder || paymentCompleted || checkingPaymentStatus) return;
    checkingPaymentStatus = true;
    try {
      const status = await requestJson("/api/payments/status", {
        method: "POST",
        body: JSON.stringify({
          submissionId: currentOrder.submissionId,
          orderId: currentOrder.orderId
        })
      });
      if (status.captured) {
        finishCheckout({
          razorpay_payment_id: status.razorpay_payment_id,
          razorpay_order_id: status.razorpay_order_id
        });
        return;
      }
      if (status.authorized) {
        gatewayStatus.textContent = `Payment ${status.razorpay_payment_id || ""} was authorized by Razorpay and is waiting to be captured. Do not pay again; keep this page open while we check status.`;
        gatewayStatus.classList.remove("hidden");
      }
      if (status.failed) {
        window.clearTimeout(paymentStatusTimer);
        checkoutAttemptResolved = true;
        if (checkout) checkout.close();
        submitButton.disabled = false;
        submitButton.textContent = "Retry Payment";
        gatewayStatus.textContent = "Razorpay reported that this payment attempt failed, so checkout was closed. If your bank or UPI app shows money was deducted, do not retry—contact admissions first. Otherwise, you can retry the payment.";
        gatewayStatus.classList.remove("hidden");
        return;
      }
    } catch {
      gatewayStatus.textContent = "Waiting for Razorpay to confirm your payment. Do not pay again while checkout is open.";
      gatewayStatus.classList.remove("hidden");
    } finally {
      checkingPaymentStatus = false;
    }

    if (!paymentCompleted && Date.now() < paymentStatusDeadline) {
      paymentStatusTimer = window.setTimeout(checkCapturedPayment, 5000);
    } else if (!paymentCompleted) {
      gatewayStatus.textContent = "Razorpay has not confirmed the payment yet. If your bank or UPI app shows success, keep this page open and contact admissions before retrying.";
      gatewayStatus.classList.remove("hidden");
    }
  }

  function startPaymentStatusPolling() {
    window.clearTimeout(paymentStatusTimer);
    paymentStatusDeadline = Date.now() + 12 * 60 * 1000;
    paymentStatusTimer = window.setTimeout(checkCapturedPayment, 3000);
  }

  function restorePendingPayment() {
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith("deplorix_pending_")) continue;
      try {
        const pending = JSON.parse(sessionStorage.getItem(key));
        if (pending.linkToken !== linkToken || !pending.submissionId || !pending.orderId) continue;
        currentOrder = {
          submissionId: pending.submissionId,
          orderId: pending.orderId,
          amount: pending.amount * 100,
          student: { name: pending.studentName }
        };
        document.querySelector("#clearForm").disabled = true;
        form.querySelectorAll("input:not(#proofFile), select").forEach((input) => { input.disabled = true; });
        if (pending.paymentResponse) {
          finishCheckout(pending.paymentResponse);
        } else {
          submitButton.disabled = true;
          submitButton.textContent = "Checking payment status…";
          gatewayStatus.textContent = "Checking the previous checkout. Do not pay again; this page will continue when Razorpay confirms the payment.";
          gatewayStatus.classList.remove("hidden");
          startPaymentStatusPolling();
        }
        return;
      } catch {
        sessionStorage.removeItem(key);
        index -= 1;
      }
    }
  }

  async function verifyPayment() {
    if (!currentOrder || !paymentResponse) return;
    if (!proofData) {
      showError(formError, "Please upload your payment screenshot before submitting.");
      return;
    }

    hideError(formError);
    submitButton.disabled = true;
    if (checkout) checkout.close();
    submitButton.textContent = "Submitting…";
    gatewayStatus.textContent = "Uploading your screenshot and saving your enrollment…";
    gatewayStatus.classList.remove("hidden");
    try {
      const verified = await requestJson("/api/payments/verify", {
        method: "POST",
        body: JSON.stringify({
          submissionId: currentOrder.submissionId,
          ...paymentResponse,
          razorpay_order_id: paymentResponse.razorpay_order_id || currentOrder.orderId,
          razorpay_payment_id: paymentResponse.razorpay_payment_id || "",
          proofData,
          proofName: proofFilename
        })
      });
      document.querySelector("#successId").textContent = verified.id;
      document.querySelector("#successName").textContent = currentOrder.student.name;
      document.querySelector("#successAmount").textContent = `₹${verified.amount}`;
      document.querySelector("#successGatewayId").textContent = verified.razorpayPaymentId || paymentResponse.razorpay_payment_id;
      sessionStorage.removeItem(`deplorix_pending_${currentOrder.submissionId}`);
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      window.history.replaceState({}, "", cleanUrl);
      form.classList.add("hidden");
      document.querySelector(".progress-panel").classList.add("hidden");
      document.querySelector(".card-intro").classList.add("hidden");
      document.querySelector("#successView").classList.remove("hidden");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      gatewayStatus.textContent = `${error.message} Your payment details are saved on this page; retry submission without paying again.`;
      gatewayStatus.classList.remove("hidden");
      submitButton.disabled = false;
      submitButton.textContent = "Retry submit";
    }
  }

  async function loadConfig() {
    if (!linkToken) {
      showError(formError, "Open the personal payment link sent to you by the admissions team.");
      return;
    }
    try {
      config = await requestJson(`/api/payment-links/${encodeURIComponent(linkToken)}`);
      document.querySelector("#amountDisplay").textContent = `₹${config.amount}`;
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
      if (paymentCompleted) {
        submitButton.disabled = false;
        submitButton.textContent = "Submit";
      }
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
    if (paymentResponse) {
      await verifyPayment();
      return;
    }
    if (!config) {
      showError(formError, "Payment settings are unavailable. Please try again later.");
      return;
    }
    if (!form.reportValidity()) return;
    if (!form.elements.declaration.checked) {
      showError(formError, "Please confirm the declaration before submitting.");
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Preparing secure checkout…";
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const order = await requestJson("/api/payments/order", {
        method: "POST",
        body: JSON.stringify({ ...data, linkToken, declaration: form.elements.declaration.checked })
      });
      currentOrder = order;
      sessionStorage.setItem(`deplorix_pending_${order.submissionId}`, JSON.stringify({
        submissionId: order.submissionId,
        orderId: order.orderId,
        amount: order.amount / 100,
        studentName: order.student.name,
        linkToken
      }));
      await loadRazorpayCheckout();

      checkoutAttemptResolved = false;
      const options = {
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: order.organizationName,
        description: "Internship Admission Fee",
        order_id: order.orderId,
        prefill: {
          name: order.student.name,
          email: order.student.email,
          contact: order.student.phone
        },
        theme: { color: "#5b38d5" },
        modal: {
          ondismiss: () => {
            if (!checkoutAttemptResolved) {
              submitButton.disabled = false;
              submitButton.innerHTML = 'Pay with Razorpay <span aria-hidden="true">→</span>';
              gatewayStatus.textContent = "Checking Razorpay for your payment status. If you cancelled checkout, you can pay again below.";
              gatewayStatus.classList.remove("hidden");
              window.clearTimeout(paymentStatusTimer);
              paymentStatusTimer = window.setTimeout(checkCapturedPayment, 1000);
            }
          }
        },
        handler: (response) => {
          checkoutAttemptResolved = true;
          finishCheckout(response);
        }
      };

      checkout = new window.Razorpay(options);
      checkout.on("payment.failed", (response) => {
        checkoutAttemptResolved = true;
        const description = response?.error?.description;
        showError(formError, description ? `Razorpay could not complete the payment: ${description}` : "Razorpay could not complete the payment. Please try again.");
        gatewayStatus.textContent = "This payment attempt failed. If your bank or UPI app shows money was deducted, do not retry—contact admissions first.";
        gatewayStatus.classList.remove("hidden");
        checkout.close();
        submitButton.disabled = false;
        submitButton.textContent = "Retry Payment";
      });
      checkout.on("payment.success", (response) => {
        checkoutAttemptResolved = true;
        finishCheckout(response);
      });
      checkout.open();
      startPaymentStatusPolling();
    } catch (error) {
      showError(formError, error.message);
      submitButton.disabled = false;
      submitButton.innerHTML = 'Pay with Razorpay <span aria-hidden="true">→</span>';
    }
  });

  document.querySelector("#clearForm").addEventListener("click", () => {
    window.setTimeout(() => {
      hideError(formError);
      gatewayStatus.classList.add("hidden");
      updateProgress();
    }, 0);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentOrder && !paymentCompleted) {
      void checkCapturedPayment();
    }
  });

  loadConfig();
  submitButton.disabled = true;
  restorePendingPayment();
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

  async function loadPayments() {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    showDashboard();
    list.innerHTML = '<div class="empty-state">Loading captured payments…</div>';
    try {
      const result = await requestJson("/api/admin/payments", {
        headers: { Authorization: `Bearer ${token}` }
      });
      payments = result.payments;
      showDashboard();
      render();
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
      !query || [payment.id, payment.applicationId, payment.fullName, payment.email, payment.phone, payment.razorpayPaymentId, payment.status]
        .some((value) => String(value || "").toLowerCase().includes(query))
    );
    paymentCount.textContent = `${visible.length} payment${visible.length === 1 ? "" : "s"}`;
    if (!visible.length) {
      list.innerHTML = '<div class="empty-state">No captured payments found.</div>';
      return;
    }
    list.innerHTML = visible.map((payment) => `
      <article class="payment-row">
        <div>
          <strong>${escapeHtml(payment.fullName)} <span class="status-badge ${payment.status.toLowerCase()}">${escapeHtml(payment.status)}</span></strong>
          <p>${escapeHtml(payment.applicationId || "No application ID")} · ₹${escapeHtml(payment.amount)} · Razorpay ${escapeHtml(payment.razorpayPaymentId || "captured")}</p>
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
        <div class="detail"><span>Application</span><strong>${escapeHtml(payment.applicationId || "Not provided")}</strong></div>
        <div class="detail"><span>Email / Phone</span><strong>${escapeHtml(payment.email)} · ${escapeHtml(payment.phone)}</strong></div>
        <div class="detail"><span>Date of birth / location</span><strong>${escapeHtml(payment.dob)} · ${escapeHtml(payment.cityState)}</strong></div>
        <div class="detail"><span>College / degree</span><strong>${escapeHtml(payment.college)} · ${escapeHtml(payment.degreeBranch)}</strong></div>
        <div class="detail"><span>Semester / graduation</span><strong>${escapeHtml(payment.currentSemester)} · ${escapeHtml(payment.gradYear)}</strong></div>
        <div class="detail"><span>Track / batch</span><strong>${escapeHtml(payment.track)} · ${escapeHtml(payment.batchDate)}</strong></div>
        <div class="detail"><span>Razorpay payment ID</span><strong>${escapeHtml(payment.razorpayPaymentId)}</strong></div>
        <div class="detail"><span>Razorpay order ID</span><strong>${escapeHtml(payment.razorpayOrderId)}</strong></div>
        <div class="detail"><span>Method / captured</span><strong>${escapeHtml(payment.razorpayMethod || "Razorpay")} · ${escapeHtml(payment.capturedAt || "")}</strong></div>
        <div class="detail"><span>Amount / payment status</span><strong>₹${escapeHtml(payment.amount)} · ${escapeHtml(payment.paymentStatus)}</strong></div>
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
