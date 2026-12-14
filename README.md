# AI Office Web

Public GitHub Pages frontend for AI Office (`비서실 지시` + `에이전트 채팅방`).

## Configuration

Edit `config.js` with your public Google OAuth Client ID and Render relay URL:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "your-client-id.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://your-relay.onrender.com"
};
```

Never place secret keys (`RELAY_SHARED_KEY`, etc.) in this repository.
