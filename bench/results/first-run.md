# First run, stopped on purpose

Held-out requests, 2026-12-26 about 14:25 UTC, code at commit b34fd6f. Stopped after the requests below, because three misses had the same cause and the fix was clear: Sarvam 105B had turned "tiny screen", "small" and "in a row" into a width limit of 1 cm, and the code checked that the quoted words were in the request but not that the number was. A limit now needs its number in the quoted words. The full run in requests.md was made after this fix. Times were taken while the same machine was recording a video.

```
ok   dc1  design checked   63.5 s  
ok   dc2  design checked   30.7 s  
ok   dc3  design checked     16 s  
ok   dc4  design checked   26.1 s  
ok   dc5  design checked   32.5 s  
MISS sd1  choosing          4.3 s  Nothing in the verified catalog meets every limit. The options below show how close each one gets. | Adafruit 1.3 i
ok   sd2  design checked     98 s  
MISS sd3  choosing          1.5 s  Nothing in the verified catalog meets every limit. The options below show how close each one gets. | Adafruit 1.3 i
MISS la1  choosing          1.6 s  Nothing in the verified catalog meets every limit. The options below show how close each one gets. | SK6812MINI add
ok   la2  design checked   41.7 s  
ok   la3  design checked    117 s  
```
