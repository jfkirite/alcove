# Built from the already packaged program tree, so nothing is compiled here.
# rpmbuild -bb packaging/alcove.spec -D 'tree <folder holding opt/ and usr/>' -D 'app_version <version>' -D 'app_url <homepage>'
# rpm stores the name of the computer that builds the package. This keeps it out.
%global _buildhost alcove
%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none
%global __provides_exclude_from ^/opt/Alcove/.*$
%global __requires_exclude_from ^/opt/Alcove/resources/.*$
%global __requires_exclude ^lib(ffmpeg|vk_swiftshader|vulkan)\\.so.*$
%define _binary_payload w19T0.zstdio
Name:           alcove
Version:        %{app_version}
Release:        1
Summary:        Private AI on your own computer
License:        MIT
URL:            %{app_url}
BuildArch:      x86_64
Requires:       xdg-utils
Requires:       ca-certificates
Requires:       fontconfig
# The model engine that setup downloads is built against these.
Requires:       libgomp.so.1()(64bit)
Requires:       libssl.so.3()(64bit)
Requires:       libstdc++.so.6()(64bit)
Requires:       (dejavu-sans-fonts or dejavu-fonts or google-noto-sans-fonts)
Recommends:     bubblewrap
%description
Chat, code, images, video and agents, running on this computer.
%install
cp -a %{tree}/. %{buildroot}/
mkdir -p %{buildroot}/usr/bin
ln -sf /opt/Alcove/alcove %{buildroot}/usr/bin/alcove
%files
%defattr(-,root,root,-)
/opt/Alcove
%attr(4755,root,root) /opt/Alcove/chrome-sandbox
/usr/bin/alcove
/usr/share/applications/alcove.desktop
/usr/share/icons/hicolor/*/apps/alcove.png
