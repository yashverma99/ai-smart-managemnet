/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#07110f",
        panel: "#0d1916",
        mint: "#67e8a5",
      },
    },
  },
  plugins: [],
};
