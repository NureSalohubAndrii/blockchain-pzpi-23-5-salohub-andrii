// Окремий процес із серверним API ЛР 3, щоб генератор навантаження не ділив із ним один потік
import { createApp } from "../../lr_3/backend/src/app.js";

const port = Number(process.env.PORT);
createApp().listen(port, "127.0.0.1", () => console.log(`ready ${port}`));
