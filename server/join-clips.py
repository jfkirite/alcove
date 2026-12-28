"""join-clips.py <result> <clip> <clip> ...: puts clips of one size and format after each other, without encoding them again."""
import sys

import av

with av.open(sys.argv[1], 'w', options={'movflags': 'faststart'}) as out:
    to, start = None, 0
    for name in sys.argv[2:]:
        with av.open(name) as clip:
            source = clip.streams.video[0]
            to = to or out.add_stream_from_template(source)
            end = start
            for packet in clip.demux(source):
                if packet.dts is None:
                    continue
                packet.pts += start
                packet.dts += start
                end = max(end, packet.pts + packet.duration)
                packet.stream = to
                out.mux(packet)
            start = end
