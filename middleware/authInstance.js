// Shared registry for the Better Auth instance. server.js creates the
// instance after the MongoDB connection is ready and registers it here
// so route/middleware files can import plain middleware without cycles.
let authInstance = null;

export const setAuthInstance = (auth) => {
  authInstance = auth;
};

export const getAuthInstance = () => authInstance;
