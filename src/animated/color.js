/** 兩個像素的顏色差多少，紅綠藍取差最多的。不看透明度 */
export function colorDistance(a, b) {
  return Math.max(
    Math.abs((a & 255) - (b & 255)),
    Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)),
    Math.abs(((a >>> 16) & 255) - ((b >>> 16) & 255))
  )
}
