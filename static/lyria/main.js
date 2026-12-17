import { createApi } from "./api.js";
import { startApp } from "./app.js";

startApp(document, createApi("/admin-api"));
