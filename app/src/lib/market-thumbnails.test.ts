// Image hosts drop photos; a market whose thumbnail fails to load shows its category image instead of an empty box.
import { describe, expect, it } from 'vitest';
import { getMarketThumbnail, thumbnailFallback } from './market-thumbnails';

const fakeImg = (src: string) => ({ src, dataset: {} as Record<string, string>, style: { display: '' } });

describe('thumbnailFallback', () => {
  it('swaps a broken thumbnail for the category image, then hides it if that breaks too', () => {
    const categoryImage = getMarketThumbnail('A question with no keyword', 5);
    const img = fakeImg('https://images.unsplash.com/photo-gone');
    const onError = thumbnailFallback(5);

    onError({ currentTarget: img as unknown as HTMLImageElement });
    expect(img.src).toBe(categoryImage);
    expect(img.style.display).toBe('');

    onError({ currentTarget: img as unknown as HTMLImageElement });
    expect(img.style.display).toBe('none');
  });
});

describe('getMarketThumbnail', () => {
  it('gives an election outside the US its own country image, not the US Capitol', () => {
    const nigeria = getMarketThumbnail("Who will win Nigeria's presidential election on January 16, 2027?", 1);
    const us = getMarketThumbnail('Who will win the US presidential election?', 1);
    expect(nigeria).toContain('Flag_of_Nigeria');
    expect(nigeria).not.toBe(us);
  });

  it('shows a cinema for a box office market', () => {
    const boxOffice = getMarketThumbnail('Will Avengers: Doomsday open above $300 million at the US box office?', 4);
    expect(boxOffice).toBe(getMarketThumbnail('Who will win the Oscar for Best Picture?', 4));
  });

  it('shows a cinema for the Golden Globes, not the gold bars of a gold market', () => {
    const globes = getMarketThumbnail('Will Disclosure Day be nominated for Best Motion Picture – Drama at the 84th Golden Globes?', 4);
    expect(globes).toBe(getMarketThumbnail('Who will win the Oscar for Best Picture?', 4));
    expect(globes).not.toBe(getMarketThumbnail('Will gold close above $3,000?', 6));
  });

  it('shows music for a Billboard chart market', () => {
    const hot100 = getMarketThumbnail('Will Mariah Carey\'s "All I Want for Christmas Is You" be No. 1 on the Billboard Hot 100 dated 12 December 2026?', 4);
    expect(hot100).toBe(getMarketThumbnail('Who will win the Grammy for Album of the Year?', 4));
  });

  it('shows a chip for Broadcom and AMD, like Nvidia', () => {
    const nvidia = getMarketThumbnail('Will Nvidia (NVDA) close at or above $140.00 on Monday 7 December 2026?', 5);
    expect(getMarketThumbnail('Will Broadcom (AVGO) close at or above $320.00 on Wednesday 9 December 2026?', 5)).toBe(nvidia);
    expect(getMarketThumbnail('Will Advanced Micro Devices (AMD) close at or above $460.00 on Tuesday 8 December 2026?', 5)).toBe(nvidia);
  });
});

describe('getMarketThumbnail keywords as whole words', () => {
  const coin = (q: string) => getMarketThumbnail(q, 3)
  it('names the coin a ticker pair is about', () => {
    expect(coin('Will SOL-USD close at or above $60 on Coinbase on Saturday 12 December 2026 (UTC)?')).toContain('/4128/')
    expect(coin('Will ETH-USD close at or above $1,350 on Coinbase on Monday 7 December 2026 (UTC)?')).toContain('/279/')
    expect(coin('Will BTC-USD close at or above $55,000 on Coinbase?')).toContain('/1/small/bitcoin')
    expect(coin('Will bitcoins be legal tender?')).toContain('bitcoin')
  })
  it('does not read a coin inside another word', () => {
    expect(getMarketThumbnail('Will Canada win the most gold medals?', 2)).not.toContain('cardano')
    expect(getMarketThumbnail('Will the United States unemployment rate rise?', 6)).not.toContain('uni.jpg')
    expect(getMarketThumbnail('Will scientists solve the protein folding benchmark?', 7)).not.toContain('solana')
    expect(getMarketThumbnail('Will they get together before the summit?', 4)).not.toContain('ethereum')
  })
})
