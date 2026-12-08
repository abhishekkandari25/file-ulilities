Libraries that come with qpdf on Linux
======================================

On Linux, File Utilities ships qpdf's own Linux build, unmodified:

  qpdf-12.4.3-bin-linux-x86_64.zip   SHA-256 03de273657212297dd27d1c7d827e30b181a96dac7f0ce8466f20b38455c1781
  qpdf-12.4.3-bin-linux-aarch64.zip  SHA-256 6141a6ab3e94f48de878748981c3a14601f56d504fca972fea642dc17595d67d

from https://github.com/qpdf/qpdf/releases/tag/v12.4.3. qpdf itself is under
the Apache License 2.0 (../qpdf-LICENSE.txt and ../qpdf-NOTICE.md).

Those builds also carry the shared libraries below. The qpdf project copied
them, unmodified, from Ubuntu 22.04 ("jammy") packages when it built qpdf;
each one was matched to its package by its ELF build ID, on both
architectures. They are separate files in resources/bin/qpdf/lib/ and can be
replaced with other builds of the same libraries.

  File               Ubuntu source package, version  Licence of the library
  libgnutls.so.30    gnutls28 3.7.3-4ubuntu1.9       LGPL-2.1-or-later
  libnettle.so.8     nettle 3.7.3-1build2            LGPL-3.0-or-later OR GPL-2.0-or-later
  libhogweed.so.6    nettle 3.7.3-1build2            LGPL-3.0-or-later OR GPL-2.0-or-later
  libidn2.so.0       libidn2 2.3.2-2build1           LGPL-3.0-or-later OR GPL-2.0-or-later
  libunistring.so.2  libunistring 1.0-1              LGPL-3.0-or-later OR GPL-2.0-or-later
  libtasn1.so.6      libtasn1-6 4.18.0-4ubuntu0.2    LGPL-2.1-or-later
  libp11-kit.so.0    p11-kit 0.24.0-6ubuntu0.1       BSD-3-Clause
  libffi.so.8        libffi 3.4.2-4                  MIT
  libjpeg.so.8       libjpeg-turbo 2.1.2-0ubuntu1    IJG AND BSD-3-Clause AND Zlib

Each library's copyright holders and full licence terms, including the parts
of it under other free licences, are in <source package>-copyright.txt in
this folder: the copyright file of that exact Ubuntu package. The GNU licences
they refer to are GPL-2.txt, GPL-3.txt, LGPL-2.1.txt and LGPL-3.txt, taken from
Ubuntu 22.04's /usr/share/common-licenses (package base-files 12ubuntu4.7).

libjpeg-turbo: this software is based in part on the work of the Independent
JPEG Group.

Source code
-----------

The complete source code of each library, exactly as Ubuntu built it (the
upstream release, Ubuntu's changes to it, and the .dsc file that ties them
together, with their checksums), is published on Launchpad:

  https://launchpad.net/ubuntu/+source/gnutls28/3.7.3-4ubuntu1.9
  https://launchpad.net/ubuntu/+source/nettle/3.7.3-1build2
  https://launchpad.net/ubuntu/+source/libidn2/2.3.2-2build1
  https://launchpad.net/ubuntu/+source/libunistring/1.0-1
  https://launchpad.net/ubuntu/+source/libtasn1-6/4.18.0-4ubuntu0.2
  https://launchpad.net/ubuntu/+source/p11-kit/0.24.0-6ubuntu0.1
  https://launchpad.net/ubuntu/+source/libffi/3.4.2-4
  https://launchpad.net/ubuntu/+source/libjpeg-turbo/2.1.2-0ubuntu1

qpdf's own source is at https://github.com/qpdf/qpdf/tree/v12.4.3.
