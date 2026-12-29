# Phone shop WhatsApp bot

Customers message a phone shop with the same questions all day: is this model available, what is the battery health, how much, which storage? This bot answers them at once from the shop's own stock list, in English and Roman Urdu, and passes everything else to the owner.

![Short demo of a customer asking about an iPhone 15](docs/screenshots/demo.gif)

**Status:** the bot works on a PC with a test chat screen. The code for Meta's official WhatsApp API is written and tested with simulated messages. It is not serving real customers yet. Every phone and price in this repo is made up.

## What it does

| | |
|---|---|
| ![Availability and battery health](docs/screenshots/stock_question.png) | ![Roman Urdu, then a bargaining request goes to the owner](docs/screenshots/roman_urdu_and_handover.png) |
| **Answers from the stock list.** Availability, storage, battery health, condition, PTA status and price in one reply. Follow up questions stay on the same phone. | **Speaks Roman Urdu and knows its limits.** Bargaining, exchanges, complaints and buying requests go to the owner. It never agrees to a discount. |
| ![A sold phone is not offered](docs/screenshots/sold_out.png) | ![A question for the owner](docs/screenshots/owner_question.png) |
| **Never offers a sold phone.** It says so and suggests the closest models in stock. | **Never makes things up.** If the shop has not filled in a detail, the owner confirms it. |

The owner updates stock on the same screen, in a CSV file, or in a Google Sheet:

![The whole screen: test chat on the left, stock list on the right](docs/screenshots/full_screen.png)

## Try it

You need Node 18 or newer. There is nothing else to install.

```
npm start
```

Then open http://localhost:3100. On Windows you can double click the START BOT file instead. [SETUP.md](SETUP.md) explains daily stock updates and connecting WhatsApp.

## How it works

1. `src/understand.js` reads the message. It handles spellings such as "i phone 14promax", local prices such as "1.5 lac", and simple Urdu script.
2. `src/bot.js` decides the reply. Every price and battery figure is copied from a stock row.
3. `src/catalogue.js` reads the stock and warns about rows it cannot trust.
4. `src/whatsapp.js` talks to the WhatsApp Cloud API. It checks Meta's signature, ignores repeated deliveries, and goes quiet when the owner replies.
5. `src/testlink.js` connects Meta's free test number to a bot running on a PC. It refuses any other number.

The replies come from written rules, not an AI model. That keeps them predictable and free to run, but unusual wording can be missed. After two messages it cannot understand, the bot calls the owner.

## Tests

```
npm test
```

The tests cover spelling, prices, sold phones, handover to the owner, forged WhatsApp calls and the stock screen. They run on every push.
