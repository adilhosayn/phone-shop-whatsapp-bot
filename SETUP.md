# Phone shop WhatsApp bot

Answers customers who ask about phones: is it available, battery health, price, storage, colour, condition and PTA status. It understands English and Roman Urdu. Every answer comes from your stock list. If something is blank in the list, the bot says you will confirm it.

The phones in the list now are **samples**. Replace them with yours.

## 1. Try it on your PC

1. Right-click the zip, choose **Extract All**, and open the extracted folder.
2. Double-click **START-BOT.bat**. If it says Node.js is missing, install the LTS version from https://nodejs.org and open the file again.
3. Your browser opens http://localhost:3100. Type on the left as if you were a customer. Your stock is on the right.

Keep the black window open while you use the bot. Closing it stops the bot.

## 2. Your daily update

Use whichever is easiest:

- **On the screen:** press **Mark sold**, edit a cell, or press **Add phone**. Then press **Save**. The bot uses the new list at once.
- **In Excel:** edit `catalogue.csv`, save it as CSV, and close Excel.
- **In Google Sheets (good for updating from your phone):** make a sheet with the same column names, set sharing to **Anyone with the link: Viewer**, and paste its link into `googleSheetLink` in `shop-settings.json`. Restart the bot. Changes arrive within about a minute.

With a Google Sheet, anyone who has the link can read it. Do not put your purchase price, IMEI numbers or customer names in it.

**Status** must be `Available` or `Sold`. Blank counts as Available. The screen warns you about rows it cannot read.

### Shop details

Open `shop-settings.json` in Notepad and fill in your shop name, address, hours, delivery, payment, warranty and instalments, between the quote marks. If one is blank, the bot passes that question to you instead of making something up. Restart the bot afterwards.

### What the bot passes to you

Bargaining, exchanges, buying requests, photo requests, complaints, voice notes and pictures, items that are not phones, and messages it does not understand twice in a row. It never agrees to a discount and never reserves a phone.

## 3. Test on real WhatsApp for free

This uses Meta's free test number. You message it from your own WhatsApp, and your own number is not changed. Only phones you add in Meta (up to 5) get replies.

On the bot's screen, open **Connect Meta's free test number**, paste the four values from your Meta app and press **Connect**. The first time only, copy the Callback URL and Verify token into Meta's webhook page and subscribe to `messages`. Meta's temporary access token expires after some hours. When it does, paste a new one and press **Connect**.

This needs `cloudflared.exe` in the bot folder. It gives the bot a temporary web address while the bot is open. Only the WhatsApp part can be reached there, not your stock screen.

## 4. Connect your shop's WhatsApp

Do this once you are happy with the answers. The connection code is included and tested against simulated WhatsApp messages. It has not been used with a real number yet.

**Choose how your number connects**

| | A WhatsApp Business app number, app still works | A separate number |
|---|---|---|
| How | Through a company approved by Meta, using "coexistence" | Directly with Meta |
| Can you still reply from the app? | Yes, and the bot goes quiet in that chat for 2 hours when you do | No. You need another tool to reply by hand |
| Extra cost | That company may charge a monthly fee | None from a middle company |
| Needs | WhatsApp Business app 2.24.17 or newer, with your number active on it for at least 7 days | A number that is not in use on WhatsApp |

The first suits a shop best, because you will want to take over chats yourself. Some of these companies use their own web address for sending, which needs a small change in `src/whatsapp.js`.

**Then**

1. In Meta's developer site, create a business app with WhatsApp added. Collect the permanent access token, phone number ID and app secret.
2. Copy `.env.example` to `.env` and fill it in. Never share `.env`.
3. Put the bot on an online server, so it works when your PC is off. Use the Google Sheet for stock there. The server needs Node 18 or newer and runs `npm start`. The `data` folder holds chat status, so use a server that keeps its files.
4. In Meta's webhook page, enter `https://your-server/webhook` and your verify token. Subscribe to `messages`, and to `smb_message_echoes` if you kept your app.

The "Customers waiting for you" list shows only on the computer running the bot. With the first option you also see every chat in your WhatsApp app.

**Fees:** Meta gives each number 1,000 free replies a month, then charges per reply (about $0.015 in Pakistan when checked in December 2026). Meta stops delivering replies after the free ones if no payment method is on file. Check https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing before you start.

## For a developer

No dependencies. `npm test` runs the tests. `src/understand.js` reads the message, `src/bot.js` decides the reply, `src/catalogue.js` reads the stock, `src/whatsapp.js` talks to Meta. The stock screen listens on 127.0.0.1 only, and the webhook uses its own port (`PORT`, default 3101).
