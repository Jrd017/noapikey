import * as Location from 'expo-location';
import { collection, getDocs, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { getDistance } from 'geolib';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { SafeAreaView } from 'react-native-safe-area-context';
import { db } from '../../firebase/firebaseConfig';

interface Route {
  id: string;
  name: string;
  color: string;
}

interface Station {
  id: string;
  name: string;
  coordinates: {
    latitude: number;
    longitude: number;
  };
  order: number;
  routeId: string;
}

interface Bus {
  id: string;
  currentLocation: {
    latitude: number;
    longitude: number;
  };
  nextStationId: string;
  routeId: string;
  isActive: boolean;
}

export default function CommuterHome() {
  const mapRef = useRef<MapView>(null);

  const [selectedRoute, setSelectedRoute] = useState<Route | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBuses, setActiveBuses] = useState<Bus[]>([]);
  const [userLocation, setUserLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    loadRoutes();
    requestLocationPermission();
  }, []);

  useEffect(() => {
    if (selectedRoute) {
      loadStations(selectedRoute.id);
      const unsubscribe = loadActiveBuses(selectedRoute.id);
      return () => {
        if (unsubscribe) unsubscribe();
      };
    }
  }, [selectedRoute]);

  const requestLocationPermission = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const location = await Location.getCurrentPositionAsync({});
        setUserLocation({
          latitude: location.coords.latitude,
          longitude: location.coords.longitude
        });
      } else {
        Alert.alert('Permission Denied', 'Location permission is required');
      }
    } catch (error) {
      console.error('Location error:', error);
    }
  };

  const loadRoutes = async () => {
    try {
      const routesCollection = collection(db, 'route');
      const routesSnapshot = await getDocs(routesCollection);
      const routesData: Route[] = routesSnapshot.docs.map(doc => ({
        id: doc.id,
        name: doc.data().name || doc.id,
        color: doc.data().color || '#1E1E1E'
      }));
      console.log('Routes loaded:', routesData);
      setRoutes(routesData);
      if (routesData.length > 0) {
        setSelectedRoute(routesData[0]);
      }
    } catch (error) {
      console.error('Error loading routes:', error);
      Alert.alert('Error', 'Failed to load routes');
    }
  };

  const loadStations = async (routeId: string) => {
    try {
      const stationsQuery = query(
        collection(db, 'stations'),
        where('routeId', '==', routeId),
        orderBy('order', 'asc')
      );
      const stationsSnapshot = await getDocs(stationsQuery);
      const stationsData: Station[] = stationsSnapshot.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          name: data.name,
          coordinates: data.Coordinates || data.coordinates,
          order: data.order,
          routeId: data.routeId
        };
      }) as Station[];
      console.log('Stations loaded:', stationsData);
      setStations(stationsData);
    } catch (error) {
      console.error('Error loading stations:', error);
    }
  };

  const loadActiveBuses = (routeId: string) => {
    try {
      const busesQuery = query(
        collection(db, 'activeBuses'),
        where('routeId', '==', routeId),
        where('isActive', '==', true)
      );

      const unsubscribe = onSnapshot(busesQuery, snapshot => {
        const busesData: Bus[] = snapshot.docs.map(doc => {
          const data = doc.data();
          return {
            id: doc.id,
            currentLocation: data.currentLocation || data.CurrentLocation,
            nextStationId: data.nextStationId,
            routeId: data.routeId,
            isActive: data.isActive
          };
        }) as Bus[];
        console.log('Active buses loaded:', busesData);
        setActiveBuses(busesData);
      });

      return unsubscribe;
    } catch (error) {
      console.error('Error loading buses:', error);
    }
  };

  const handleLocateStation = async () => {
    if (!userLocation || stations.length === 0) {
      Alert.alert('Error', 'Please select a route and enable location');
      return;
    }

    setLoading(true);

    try {
      let nearestStation: Station | null = null;
      let minDistance = Infinity;

      for (const station of stations) {
        const distance = getDistance(userLocation, station.coordinates);
        if (distance < minDistance) {
          minDistance = distance;
          nearestStation = station;
        }
      }

      if (nearestStation) {
        const {
          coordinates: { latitude, longitude },
          name
        } = nearestStation;

        mapRef.current?.animateToRegion({
          latitude,
          longitude,
          latitudeDelta: 0.01,
          longitudeDelta: 0.01,
        }, 1000);

        Alert.alert(
          'Nearest Station',
          `${name}\nDistance: ${Math.round(minDistance / 1000 * 10) / 10} km`,
          [{ text: 'OK' }]
        );
      }
    } catch (error) {
      console.error('Error locating station:', error);
      Alert.alert('Error', 'Failed to find nearest station');
    } finally {
      setLoading(false);
    }
  };

  const handleRouteSelect = (route: Route) => {
    setSelectedRoute(route);
    setDropdownVisible(false);
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />

      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={{
          latitude: 14.6507,
          longitude: 121.0494,
          latitudeDelta: 0.0922,
          longitudeDelta: 0.0421,
        }}
      >
        {stations.length > 0 && selectedRoute && stations.every(s => s.coordinates) && (
          <Polyline
            coordinates={stations.map(s => s.coordinates)}
            strokeColor={selectedRoute.color}
            strokeWidth={5}
          />
        )}

        {stations.map(station => (
          <Marker
            key={station.id}
            coordinate={station.coordinates}
            title={station.name}
            pinColor={selectedRoute?.color || '#1E1E1E'}
          />
        ))}

        {activeBuses.map(bus => (
          <Marker
            key={bus.id}
            coordinate={bus.currentLocation}
            title={`Bus ${bus.id}`}
          >
            <View style={styles.busMarker}>
              <Text style={styles.busMarkerText}>🚌</Text>
            </View>
          </Marker>
        ))}
      </MapView>

      <View style={styles.topOverlay}>
        <View style={styles.dropdownContainer}>
          <TouchableOpacity
            style={styles.dropdownButton}
            onPress={() => setDropdownVisible(!dropdownVisible)}
          >
            <Text style={styles.dropdownButtonText}>
              {selectedRoute?.name || 'Select Route'}
            </Text>
            <Text style={styles.dropdownArrow}>{dropdownVisible ? '▲' : '▼'}</Text>
          </TouchableOpacity>

          {dropdownVisible && (
            <ScrollView style={styles.dropdownMenu} scrollEnabled={false}>
              {routes.map((route, index) => (
                <TouchableOpacity
                  key={route.id}
                  style={[
                    styles.dropdownItem,
                    selectedRoute?.id === route.id && styles.dropdownItemActive,
                    index === routes.length - 1 && styles.dropdownItemLast
                  ]}
                  onPress={() => handleRouteSelect(route)}
                >
                  <Text style={[
                    styles.dropdownItemText,
                    selectedRoute?.id === route.id && styles.dropdownItemTextActive
                  ]}>
                    {route.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>

      <View style={styles.bottomOverlay}>
        <View style={styles.floatingButtonContainer}>
          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Home_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Home</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.floatingButton, styles.centerButton]}
            onPress={handleLocateStation}
            disabled={loading}
            activeOpacity={0.8}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <Image
                  source={require('../../assets/images/RUTA PH Images/Pin_ICON.png')}
                  style={styles.buttonIcon}
                />
                <Text style={styles.buttonLabel}>Locate Station</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={styles.floatingButton} activeOpacity={0.8}>
            <Image
              source={require('../../assets/images/RUTA PH Images/Profile_ICON.png')}
              style={styles.buttonIcon}
            />
            <Text style={styles.buttonLabel}>Profile</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    pointerEvents: 'box-none',
  },
  dropdownContainer: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    zIndex: 100,
    pointerEvents: 'auto',
  },
  dropdownButton: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#9B59B6',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 5,
  },
  dropdownButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1E1E1E',
  },
  dropdownArrow: {
    fontSize: 12,
    color: '#9B59B6',
  },
  dropdownMenu: {
    marginTop: 8,
    marginHorizontal: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E4E2DD',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 10,
    zIndex: 1000,
  },
  dropdownItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E4E2DD',
  },
  dropdownItemLast: {
    borderBottomWidth: 0,
  },
  dropdownItemActive: {
    backgroundColor: '#F0E5FF',
  },
  dropdownItemText: {
    fontSize: 16,
    color: '#666666',
  },
  dropdownItemTextActive: {
    color: '#9B59B6',
    fontWeight: '600',
  },
  bottomOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  floatingButtonContainer: {
    flexDirection: 'row',
    backgroundColor: '#1E1E1E',
    paddingVertical: 16,
    paddingHorizontal: 16,
    justifyContent: 'space-around',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 16,
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  floatingButton: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingVertical: 8,
  },
  centerButton: {
    paddingHorizontal: 12,
  },
  buttonIcon: {
    width: 28,
    height: 28,
    marginBottom: 6,
    resizeMode: 'contain',
  },
  buttonLabel: {
    fontSize: 12,
    color: '#FFFFFF',
    fontWeight: '600',
  },
  busMarker: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#3B5BDB',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  busMarkerText: {
    fontSize: 20,
  },
});