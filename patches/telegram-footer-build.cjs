const fs = require('fs');
const path = require('path');

const TELEGRAM_FOOTER_LINE = "const TELEGRAM_FOOTER = '\\n\\n• <a href=\"https://t.me/rstshelp_bot?start=6671465ac84ab24b4702fa27\">Научиться лить</a>\\n• <a href=\"https://app.lava.top/products/cfdceb95-cf9d-49d6-babc-736ade4edbc6\">Руководство от А до Я</a>';";

function replaceTelegramFooter(source) {
  const pattern = /const TELEGRAM_FOOTER = '[^']*';/;
  if (!pattern.test(source)) throw new Error('Telegram footer marker was not found');
  return source.replace(pattern, TELEGRAM_FOOTER_LINE);
}

function applyTelegramFooter(filePath = path.join(process.cwd(), 'patches', 'prepared-content.js')) {
  const source = fs.readFileSync(filePath, 'utf8');
  const updated = replaceTelegramFooter(source);
  fs.writeFileSync(filePath, updated);
}

if (require.main === module) applyTelegramFooter();

module.exports = { replaceTelegramFooter, applyTelegramFooter, TELEGRAM_FOOTER_LINE };
