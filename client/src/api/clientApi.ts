import axios from "axios";
import type { AxiosError, AxiosInstance } from "axios";

// In production the client is served same-origin as the API, so default to the
// relative `/api` base; local dev overrides this via VITE_API_URL in .env.local.
const URL: string = import.meta.env.VITE_API_URL || '/api';
axios.defaults.withCredentials = true;

// Shape of the `{ message }` error envelope every route handler returns.
type ApiErrorBody = { message?: string };

const clientApi: AxiosInstance = axios.create({
  withCredentials: true,
  baseURL: URL
})

// The session is an httpOnly cookie the browser attaches (withCredentials), so there is no
// token to read, refresh or retry. A 401 means signed out; a 5xx or network error never does.
clientApi.interceptors.response.use(
  response => response,
  (error: AxiosError<ApiErrorBody>) => {
    console.error(error.response?.data?.message, error);
    return Promise.reject(error);
  }
)

export default clientApi;
