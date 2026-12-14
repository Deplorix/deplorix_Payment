const { resolve } = require("node:path");

module.exports = {
  build: {
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        payment: resolve(__dirname, "payment.html"),
        admin: resolve(__dirname, "admin.html")
      }
    }
  }
};
