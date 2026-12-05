import axios from "axios";

// ── Route-epoch tracking ──
// Ensures route-change cancellation only aborts requests from previous routes,
// never freshly started requests belonging to the newly mounted route.
let _requestEpoch = 0;
let _lastRoutePath = null;

export const getRequestEpoch = () => _requestEpoch;

export const syncRouteEpoch = (pathname) => {
  if (_lastRoutePath === null) {
    _lastRoutePath = pathname;
    return _requestEpoch;
  }
  if (_lastRoutePath !== pathname) {
    _lastRoutePath = pathname;
    _requestEpoch += 1;
  }
  return _requestEpoch;
};

export const isRequestCanceled = (error) =>
  axios.isCancel(error) ||
  error?.name === "CanceledError" ||
  error?.code === "ERR_CANCELED" ||
  error?.name === "AbortError";

/**
 * Shared request tracker for Axios instances.
 * Tracks AbortControllers tagged with the route epoch they were created in.
 */
export const createRequestTracker = () => {
  const controllers = new Map(); // AbortController -> epoch

  const trackController = (controller, epoch = _requestEpoch) => {
    if (!controller) return () => {};
    controllers.set(controller, epoch);
    return () => controllers.delete(controller);
  };

  const attachInterceptors = (
    axiosInstance,
    formatErrorMessage = (error) =>
      error?.response?.data?.message || error.message || "Request failed"
  ) => {
    axiosInstance.interceptors.request.use((config) => {
      if (!config.signal) {
        const controller = new AbortController();
        config.signal = controller.signal;
        config._abortController = controller;
        controllers.set(controller, _requestEpoch);
      }
      return config;
    });

    axiosInstance.interceptors.response.use(
      (response) => {
        if (response.config?._abortController) {
          controllers.delete(response.config._abortController);
        }
        return response;
      },
      (error) => {
        if (error.config?._abortController) {
          controllers.delete(error.config._abortController);
        }
        if (isRequestCanceled(error)) {
          return Promise.reject(error);
        }
        const message = formatErrorMessage(error);
        if (message === null) {
          return Promise.reject(error);
        }
        return Promise.reject(new Error(message));
      }
    );
  };

  const cancelAll = (beforeEpoch) => {
    for (const [controller, epoch] of controllers.entries()) {
      if (beforeEpoch !== undefined && epoch >= beforeEpoch) {
        continue;
      }
      controllers.delete(controller);
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
  };

  return { trackController, attachInterceptors, cancelAll };
};

const clientTracker = createRequestTracker();

const client = axios.create({
  baseURL: import.meta.env.VITE_MOVIE_API || "",
  timeout: 8000,
});

clientTracker.attachInterceptors(client);

/**
 * Cancel pending API requests (optionally only those started before `beforeEpoch`).
 * Call this on route change to free up network connections.
 */
export const cancelAllPendingRequests = (beforeEpoch) => {
  clientTracker.cancelAll(beforeEpoch);
};

export default client;
