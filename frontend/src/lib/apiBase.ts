/** Where the Mensa backend lives; read in more than one place, so kept here. */
export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8787").replace(/\/+$/, "");
