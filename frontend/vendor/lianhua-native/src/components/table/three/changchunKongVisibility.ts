export function hideKongFace(meld: {type: string; concealed?: boolean}, viewerRelativeSeat: number): boolean {
  return Boolean(meld.concealed) || (meld.type === 'angang' && viewerRelativeSeat !== 0)
}
