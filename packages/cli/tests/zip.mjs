import { crc32, deflateRawSync } from 'node:zlib'
// A streaming, deflated archive with length fields in data descriptors,
// like a workspace export. Avoid any archive fixture containing customer data.
export function zip(files) {
  const local = [],
    central = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path),
      body = Buffer.from(content)
    const deflated = deflateRawSync(body)
    const entry = Buffer.alloc(30),
      descriptor = Buffer.alloc(16),
      info = Buffer.alloc(46)
    entry.writeUInt32LE(0x04034b50)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(8, 6)
    entry.writeUInt16LE(8, 8)
    entry.writeUInt16LE(name.length, 26)
    descriptor.writeUInt32LE(0x08074b50)
    descriptor.writeUInt32LE(crc32(body), 4)
    descriptor.writeUInt32LE(deflated.length, 8)
    descriptor.writeUInt32LE(body.length, 12)
    info.writeUInt32LE(0x02014b50)
    entry.copy(info, 6, 4, 14)
    descriptor.copy(info, 16, 4)
    info.writeUInt16LE(name.length, 28)
    info.writeUInt32LE(offset, 42)
    local.push(entry, name, deflated, descriptor)
    central.push(info, name)
    offset += entry.length + name.length + deflated.length + descriptor.length
  }
  const end = Buffer.alloc(22),
    directory = Buffer.concat(central)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(central.length / 2, 8)
  end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}
