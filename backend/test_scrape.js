const fetch = require('node-fetch');
const cheerio = require('cheerio');

async function scrape() {
  const res = await fetch('https://maoridictionary.co.nz/');
  const html = await res.text();
  const $ = cheerio.load(html);
  
  // Find sections or widgets that might be the word of the day
  const bodyText = $('body').text();
  console.log("Contains 'word of the day'?", bodyText.toLowerCase().includes('word of the day'));
  console.log("Contains 'kupu o te rā'?", bodyText.toLowerCase().includes('kupu o te rā'));
  
  // Let's print out the main blocks
  $('.block, .widget, section, aside, .word-of-the-day, #word-of-the-day').each((i, el) => {
    const text = $(el).text().trim().substring(0, 100).replace(/\s+/g, ' ');
    if (text.toLowerCase().includes('word') || text.toLowerCase().includes('kupu')) {
      console.log('Found candidate:', text);
      console.log('HTML:', $(el).html().substring(0, 500));
    }
  });
}
scrape().catch(console.error);
