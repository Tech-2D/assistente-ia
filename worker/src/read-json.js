const invalid = () => Object.assign(new Error('Confira os dados informados.'), { status: 400, code: 'invalid-argument' })

export async function readJson(request,max = 1048576) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw Object.assign(invalid(),{status:415})
  if (Number(request.headers.get('Content-Length')) > max) throw Object.assign(invalid(),{status:413})
  let size=0,text=''
  const decoder = new TextDecoder(), reader = request.body?.getReader()
  if (reader) while (true) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.byteLength
    if (size > max) { await reader.cancel(); throw Object.assign(invalid(),{status:413}) }
    text += decoder.decode(next.value,{stream:true})
  }
  text += decoder.decode()
  try { return JSON.parse(text) } catch { throw invalid() }
}
