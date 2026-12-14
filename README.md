# DeploriX Payment Portal

Standalone student payment and enrollment review portal.

## Setup

1. Install Node.js 20 or later.
2. Create a MongoDB database/user and allow the server's IP address in MongoDB network access settings.
3. In PowerShell, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1`. Enter the MongoDB URI, Razorpay Key ID and Key Secret, and a unique admin password when prompted. Use **test keys** (`rzp_test_...`) while testing. The script creates a random session secret and stores settings in the ignored `.env` file. Do not share `.env` or the Razorpay Key Secret.
4. Install dependencies and start the portal:

   ```powershell
   npm install
   npm run dev
   ```

Open `http://127.0.0.1:4174/admin.html` and sign in. Set the fee in INR and generate a unique payment link for the student. Share the generated link; the student cannot edit its amount. Students must open their issued link to complete details, pay through Razorpay, attach a payment screenshot, and submit for review.

The server connects to the `deplorix_payment` database by default and creates `payments` and `payment_links` collections with indexes for payment IDs and hashed link tokens. Set `MONGODB_DB` to change the database. Student details, payment metadata, review status, and the required screenshot are saved in MongoDB. Each link stores an immutable INR amount on the server and can only be paid once.

The server creates Razorpay orders using the amount stored against that payment link; client-supplied amounts are ignored. It verifies the Checkout HMAC signature with the server-only Key Secret, then confirms the payment is captured and matches the stored amount before marking the link paid. Only the Key ID is returned to the browser. Enable automatic payment capture in the Razorpay Dashboard. A successful gateway payment is recorded as **Captured**; the admin approval page separately tracks the enrollment review status.

Uploaded screenshots are checked for type and signature and limited to 5 MB. Admin sign-in uses `ADMIN_PASSWORD`; the short-lived signed admin token is kept in session storage. Only the server API can read proof images or approve/reject captured-payment enrollments.

## Deployment

Deploy this folder as a Node.js service with the environment variables configured in the hosting provider. Use the Razorpay live Key ID and Key Secret only after testing with test keys. Set `NODE_ENV=production` and expose the service over HTTPS. In production, the server listens on `0.0.0.0` by default; set `HOST` explicitly only if the hosting environment requires a different bind address. The included Express server serves the payment pages and API from one origin, so the API does not require public cross-origin access. MongoDB connection pooling uses the Node driver defaults; review MongoDB Atlas connection counts and request latency before changing pool settings.
